"""Safe upgrade protocol values; never preserve command output or download URLs."""

STAGES = {
    "start_script": "启动升级脚本",
    "download_binary": "下载安装包",
    "download_signature": "下载签名",
    "verify_release": "校验发布签名",
    "check_expiry": "检查下载有效期",
    "stage_binary": "准备新程序",
    "replace_binary": "替换程序",
    "binary_replaced": "程序已替换",
}
REASONS = {
    "unsupported_arch": "系统架构不支持",
    "invalid_expiry": "下载有效期无效",
    "missing_dependency": "升级所需程序缺失",
    "lock_unavailable": "无法获取维护锁",
    "lock_busy": "已有维护操作正在执行",
    "uninstall_pending": "正在卸载",
    "download_expired": "下载地址已过期",
    "download_binary_failed": "安装包下载失败",
    "download_signature_failed": "签名下载失败",
    "verify_release_failed": "发布签名校验失败",
    "stage_binary_failed": "新程序准备失败",
    "replace_binary_failed": "程序替换失败",
}
