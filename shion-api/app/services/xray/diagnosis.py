"""Project safe runtime and delivery evidence into one actionable diagnosis."""

from datetime import UTC, datetime

from app.core.diagnostics import safe_detail
from app.services.xray.policies import LEDGER_ERRORS, LEDGER_RECOVERY_HINT, TERMINAL_SYNC_ERRORS


def diagnose(*, online, maintenance, runtime, publication, failures, required, geodata_ready, overdue):
    def result(category, title, detail, hint, action="none", code="", stage=""):
        return dict(
            category=category, title=title, detail=safe_detail(detail), hint=hint, action=action, code=code, stage=stage
        )

    failure = max(failures, key=lambda value: (value["code"] in TERMINAL_SYNC_ERRORS, value["last_seen"]), default=None)
    if not online:
        return result(
            "offline",
            "客户端离线，无法确认发布",
            "未收到有效的客户端在线报告",
            "检查 Agent 服务与主控连接，恢复在线后刷新状态。",
            code="agent_offline",
        )
    if maintenance:
        elapsed = max(
            0,
            int(
                (
                    datetime.now(UTC) - datetime.fromisoformat(maintenance["started_at"] or maintenance["created_at"])
                ).total_seconds()
            ),
        )
        duration = f"{elapsed // 60} 分 {elapsed % 60} 秒" if elapsed >= 60 else f"{elapsed} 秒"
        status = "排队等待中" if maintenance["status"] == "pending" else "执行中"
        detail = f"【{maintenance['label']}】{status}，已耗时 {duration}"
        if failure:
            reason = LEDGER_ERRORS.get(failure["code"]) or failure.get("detail") or "同步未确认"
            detail += f"；{reason} [{failure['code']}]"
        diagnosis = result(
            "maintenance",
            "客户端维护任务占用中",
            detail,
            LEDGER_RECOVERY_HINT
            if failure and failure["code"] in LEDGER_ERRORS
            else "查看任务详情；可取消排队任务或纯状态核对等待，远端变更不可直接取消。",
            "open_tasks",
            failure["code"] if failure else "maintenance_busy",
        )
        return {**diagnosis, "task_id": maintenance["id"], "cancelable": maintenance["cancelable"]}
    runtime = runtime or (publication.report.get("runtime", publication.report) if publication else {})
    code, stage = runtime.get("error_code", ""), runtime.get("error_stage", "")
    detail = runtime.get("error_detail") or runtime.get("error", "")
    ledger_code = failure["code"] if failure and failure["code"] in LEDGER_ERRORS else code
    if ledger_code in LEDGER_ERRORS:
        return result(
            "authorization",
            "旧账本代次已退役" if ledger_code == "ledger_generation_retired" else "账本代次已变更",
            LEDGER_ERRORS[ledger_code],
            LEDGER_RECOVERY_HINT,
            "none",
            ledger_code,
            failure["stage"] if failure else stage or "authorization",
        )
    if code.startswith(("geoip_", "geosite_", "geodata_")) or required and not geodata_ready:
        files = (runtime.get("geodata") or {}).get("files", {})
        labels = {
            "missing": "缺失",
            "unconfigured": "未配置来源",
            "downloading": "下载中",
            "ready": "已就绪",
            "error": "下载失败",
            "unknown": "待确认",
        }
        statuses = []
        for kind in required:
            item = files.get(kind, {})
            text = labels.get(item.get("state", "unknown"), "待确认")
            if item.get("state") == "ready" and not item.get("matches_source"):
                text = "来源待更新"
            statuses.append(f"{kind}：{text}" + (f"（{item['error_code']}）" if item.get("error_code") else ""))
        return result(
            "geodata",
            "GEO 资源尚未就绪",
            "；".join(filter(None, [detail, *statuses])),
            "检查 GEO 来源、下载状态及规则引用的分类，资源就绪后重试发布。",
            "open_geodata",
            code or "geodata_pending",
            stage or "geodata",
        )
    if failure:
        return result(
            "authorization",
            "授权或账本同步未确认",
            failure.get("detail") or f"同步阶段 {failure['stage']}，错误码 {failure['code']}",
            "核对 Agent 版本、账本与连接状态，再尝试强制同步授权。",
            "force_sync",
            failure["code"],
            failure["stage"],
        )
    if runtime.get("offline_protection") or code.startswith(("authorization_", "ledger_")):
        return result(
            "authorization",
            "授权未确认，内核受到保护",
            detail or "授权离线保护中，尚未确认有效授权",
            "检查账本及授权状态；强制同步不会清空用量或绕过账本校验。",
            "force_sync",
            code or "authorization_offline",
            stage or "authorization",
        )
    if code:
        titles = {
            "port_in_use": "监听端口已被占用",
            "port_permission_denied": "没有监听端口的权限",
            "listen_address_invalid": "监听地址不可用",
            "cert_file_missing": "证书文件缺失",
            "cert_invalid": "证书或私钥无效",
            "invalid_config": "配置构建失败",
        }
        cert = code.startswith("cert_") or code == "certificate_recovery_required"
        config = cert or code in titles
        return result(
            "config" if config else "runtime",
            titles.get(code, "Xray 配置或运行失败"),
            detail or "Agent 未提供更多定位信息",
            "检查证书安装及证书与私钥配对。" if cert else "检查入站监听地址、端口和配置；修正后重试发布。",
            "open_certs" if cert else "edit_inbounds" if config else "retry_publish",
            code,
            stage,
        )
    if overdue:
        return result(
            "timeout",
            "发布确认超时",
            "预期时间内未收到匹配的配置应用回执",
            "先刷新核对远端运行状态；超时不代表远端已停止执行。",
            "retry_publish",
            "publication_unconfirmed",
        )
    if publication and publication.status in {"pending", "applying", "unknown", "failed", "recovery_failed"}:
        return result(
            "unknown",
            "配置发布尚未确认",
            runtime.get("error") or "等待 Agent 接收、校验并应用配置",
            "刷新状态；若发布失败或结果未知，请核对 Agent 日志后重试。",
            "retry_publish" if publication.status in {"unknown", "failed", "recovery_failed"} else "none",
            "publication_" + publication.status,
            runtime.get("publication_stage", ""),
        )
    return None
