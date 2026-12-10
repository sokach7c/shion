"""GeoIP/GeoSite protobuf and MMDB city database parsers."""

from collections.abc import Iterator
from contextlib import nullcontext
from ipaddress import IPv6Address, ip_address
from pathlib import Path

import maxminddb


def validate_city_database(path: Path) -> None:
    with maxminddb.open_database(str(path)) as reader:
        if "city" not in reader.metadata().database_type.lower():
            raise ValueError("请提供未压缩的 City MMDB 数据库，而非 Country / ASN 或压缩包")


def lookup_locations(path: Path | None, nodes: list[dict]) -> list[dict]:
    locations = []
    with maxminddb.open_database(str(path)) if path is not None else nullcontext() as reader:
        if reader is not None and "city" not in reader.metadata().database_type.lower():
            raise ValueError("当前定位文件不是 City MMDB，请修改下载地址并重新下载城市数据库")
        for node in nodes:
            location = {**node, "country": "", "city": "", "latitude": None, "longitude": None}
            if reader is not None:
                # IPv6 is used only when IPv4 is absent, never after an IPv4 miss.
                for value in (node["public_ipv4"] or node["public_ipv6"],):
                    if not value:
                        continue
                    try:
                        address = ip_address(value)
                    except ValueError:
                        continue
                    if isinstance(address, IPv6Address) and address.ipv4_mapped:
                        address = address.ipv4_mapped
                    if not address.is_global or (address.version == 6 and reader.metadata().ip_version == 4):
                        continue
                    record = reader.get(str(address))
                    if not isinstance(record, dict):
                        continue
                    candidate: dict = {"country": "", "city": "", "latitude": None, "longitude": None}
                    for field in ("country", "city"):
                        entry = record.get(field)
                        if not isinstance(entry, dict):
                            continue
                        names = entry.get("names")
                        if isinstance(names, dict):
                            for language in ("zh-CN", "en"):
                                name = names.get(language)
                                if isinstance(name, str) and name.strip():
                                    candidate[field] = name.strip()[:120]
                                    break
                        if field == "country" and not candidate[field]:
                            code = entry.get("iso_code")
                            if isinstance(code, str):
                                candidate[field] = code.strip()[:120]
                    coordinates = record.get("location")
                    if isinstance(coordinates, dict):
                        latitude, longitude = coordinates.get("latitude"), coordinates.get("longitude")
                        if (
                            isinstance(latitude, (int, float))
                            and not isinstance(latitude, bool)
                            and isinstance(longitude, (int, float))
                            and not isinstance(longitude, bool)
                            and -90 <= latitude <= 90
                            and -180 <= longitude <= 180
                        ):
                            candidate.update(latitude=latitude, longitude=longitude)
                    location.update(candidate)
            locations.append(location)
    return locations


def protobuf_fields(data: memoryview) -> Iterator[tuple[int, int, int | memoryview]]:
    position = 0

    def varint() -> int:
        nonlocal position
        value = 0
        for shift in range(0, 70, 7):
            if position >= len(data):
                break
            byte = data[position]
            position += 1
            if shift == 63 and byte > 1:
                break
            value |= (byte & 127) << shift
            if byte < 128:
                return value
        raise ValueError("GEO 数据库包含无效的 Protobuf 整数")

    while position < len(data):
        tag = varint()
        number, wire = tag >> 3, tag & 7
        if not number:
            raise ValueError("GEO 数据库字段无效")
        if wire == 0:
            yield number, wire, varint()
            continue
        if wire not in {1, 2, 5}:
            raise ValueError("GEO 数据库不是支持的 Protobuf DAT 格式")
        size = varint() if wire == 2 else 8 if wire == 1 else 4
        end = position + size
        if end > len(data):
            raise ValueError("GEO 数据库不完整")
        value = data[position:end]
        position = end
        yield number, wire, value


def parse_categories(content: bytes, kind: str) -> list[str]:
    # Xray GeoIPList / GeoSiteList: repeated entry=1; country_code=1, records=2.
    categories: set[str] = set()
    for number, wire, entry in protobuf_fields(memoryview(content)):
        if number != 1:
            continue
        if wire != 2 or not isinstance(entry, memoryview):
            raise ValueError("GEO 数据库分类格式无效")
        code = ""
        for field, field_wire, value in protobuf_fields(entry):
            if field == 1:
                if field_wire != 2 or not isinstance(value, memoryview):
                    raise ValueError("GEO 分类名称无效")
                try:
                    code = bytes(value).decode("utf-8").lower()
                except UnicodeDecodeError as error:
                    raise ValueError("GEO 分类名称不是 UTF-8") from error
                if (
                    not code
                    or len(code) > 200
                    or any(not (char.isascii() and (char.isalnum() or char in "-_.!")) for char in code)
                ):
                    raise ValueError("GEO 分类名称包含不支持的字符")
            elif field == 2:
                if field_wire != 2 or not isinstance(value, memoryview):
                    raise ValueError("GEO 分类记录无效")
                fields = {key: (record_wire, record) for key, record_wire, record in protobuf_fields(value)}
                if kind == "geoip":
                    ip_wire, ip = fields.get(1, (2, b""))
                    prefix_wire, prefix = fields.get(2, (0, 0))
                    if (
                        ip_wire != 2
                        or not isinstance(ip, memoryview)
                        or len(ip) not in {4, 16}
                        or prefix_wire != 0
                        or not isinstance(prefix, int)
                        or prefix > len(ip) * 8
                    ):
                        raise ValueError("GeoIP 下载内容不是有效的 IP 数据库")
                else:
                    type_wire, domain_type = fields.get(1, (0, 0))
                    domain_wire, domain = fields.get(2, (2, b""))
                    if (
                        type_wire != 0
                        or domain_type not in {0, 1, 2, 3}
                        or domain_wire != 2
                        or not isinstance(domain, memoryview)
                        or not len(domain)
                    ):
                        raise ValueError("GeoSite 下载内容不是有效的域名数据库")
        if not code:
            raise ValueError("GEO 数据库存在无名称分类")
        categories.add(code)
        if len(categories) > 20000:
            raise ValueError("GEO 数据库分类数量超过 20000")
    if not categories:
        raise ValueError("GEO 数据库没有分类，请使用 Xray 的未压缩 DAT 文件")
    return sorted(categories)
