"""规范节点名称的基础查询。"""

import re

_INFO_NODE_RE = re.compile(r"^(剩余流量|剩余订阅流量|距离下次重置剩余|套餐到期|订阅到期|到期时间|过期时间)\s*[:：]")
_PIPE_INFO_NODE_RE = re.compile(r"^(余额|会员)\s*\|")
_UPDATE_HINT_NODE_RE = re.compile(r"(版本太旧|请更新|更新软件|去官网更新)")


def is_subscription_info_node_name(name: str) -> bool:
    value = name.strip()
    return bool(_INFO_NODE_RE.search(value) or _PIPE_INFO_NODE_RE.search(value) or _UPDATE_HINT_NODE_RE.search(value))
