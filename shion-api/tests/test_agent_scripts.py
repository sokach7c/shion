"""End-to-end sandbox tests for agent-bootstrap.sh."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import stat
import subprocess
import tempfile
from pathlib import Path
from unittest import TestCase

from app.services.fleet import installation


def _write_exec(path: Path, content: str) -> None:
    path.write_text(content)
    path.chmod(0o755)


class AgentScriptTests(TestCase):
    def test_shell_syntax_and_generated_script(self):
        with tempfile.TemporaryDirectory() as tmp:
            rendered = Path(tmp) / "agent.sh"
            rendered.write_text(installation.script("https://panel.example.com"))
            proc = subprocess.run(["bash", "-n", str(rendered)], capture_output=True, text=True, check=False)
            self.assertEqual(proc.returncode, 0, proc.stderr)

    def _build_sandbox(
        self,
        tmp: Path,
        *,
        bootstrap_body: str,
        binary_bytes: bytes,
        crash_start=False,
        ntp_synced: str | None = None,
        server_date: str | None = None,
    ):
        root = tmp / "root"
        bin_dir = tmp / "fakebin"
        bin_dir.mkdir(parents=True, exist_ok=True)
        (root / "usr/local/bin").mkdir(parents=True, exist_ok=True)
        (root / "etc/systemd/system/multi-user.target.wants").mkdir(parents=True, exist_ok=True)
        (root / "run").mkdir(parents=True, exist_ok=True)

        state_file = tmp / "systemd.state"
        state_file.write_text("inactive\n0\n")
        (tmp / "bootstrap.resp").write_text(bootstrap_body)
        (tmp / "agent.bin").write_bytes(binary_bytes)

        # Ensure installation succeeds even when openssl is broken/unavailable on a fresh system.
        _write_exec(bin_dir / "openssl", "#!/usr/bin/env bash\necho 'openssl must not be required' >&2\nexit 127\n")
        _write_exec(
            bin_dir / "uname",
            """#!/usr/bin/env bash
case "${1:-}" in
  -s) echo Linux ;;
  -m) echo x86_64 ;;
  *) echo Linux ;;
esac
""",
        )
        _write_exec(bin_dir / "sleep", "#!/usr/bin/env bash\nexit 0\n")
        _write_exec(bin_dir / "journalctl", "#!/usr/bin/env bash\necho 'fake journal line'\n")
        if ntp_synced is not None:
            _write_exec(
                bin_dir / "timedatectl",
                f"""#!/usr/bin/env bash
if [[ ${{1:-}} == 'show' ]]; then
  echo 'NTPSynchronized={ntp_synced}'
  exit 0
fi
echo 'System clock synchronized: {ntp_synced}'
""",
            )
        header_line = f"Date: {server_date}" if server_date else ""
        _write_exec(
            bin_dir / "curl",
            f"""#!/usr/bin/env bash
out='' wfmt='' url='' hdr=''
while (($# > 0)); do
  case "$1" in
    -o) out=$2; shift 2 ;;
    -w) wfmt=$2; shift 2 ;;
    -D) hdr=$2; shift 2 ;;
    --config|--proto|--proto-redir|--connect-timeout|--max-time|--max-filesize) shift 2 ;;
    --) shift; url=$1; break ;;
    -*) shift ;;
    *) url=$1; shift ;;
  esac
done
if [[ $url == *"/api/v1/remote/installation"* ]]; then
  if [[ -n $hdr ]]; then
    printf 'HTTP/1.1 200 OK\\r\\n' > "$hdr"
    if [[ -n "{header_line}" ]]; then
      printf '%s\\r\\n' "{header_line}" >> "$hdr"
    fi
    printf '\\r\\n' >> "$hdr"
  fi
  cp "{tmp / "bootstrap.resp"}" "$out"
  [[ -n $wfmt ]] && printf '200'
else
  cp "{tmp / "agent.bin"}" "$out"
fi
""",
        )
        crash_flag = "true" if crash_start else "false"
        _write_exec(
            bin_dir / "systemctl",
            f"""#!/usr/bin/env bash
state_file="{state_file}"
read_state() {{ sed -n '1p' "$state_file"; }}
read_pid() {{ sed -n '2p' "$state_file"; }}
case "$1" in
  show)
    prop=''; unit=''
    shift
    while (($# > 0)); do
      case "$1" in
        -p) prop=$2; shift 2 ;;
        *) unit=$1; shift ;;
      esac
    done
    if [[ $unit == shion-agent-uninstall.* ]]; then
      case "$prop" in
        LoadState) echo "LoadState=not-found" ;;
        ActiveState) echo "ActiveState=inactive" ;;
        SubState) echo "SubState=dead" ;;
      esac
      exit 0
    fi
    case "$prop" in
      LoadState)
        if [[ -e "{root}/etc/systemd/system/shion-agent.service" ]]; then echo "LoadState=loaded"; else echo "LoadState=not-found"; fi
        ;;
      ActiveState) echo "ActiveState=$(read_state)" ;;
      SubState) echo "SubState=running" ;;
      MainPID) echo "MainPID=$(read_pid)" ;;
    esac
    ;;
  is-active)
    [[ $(read_state) == active ]]
    ;;
  is-enabled)
    [[ -L "{root}/etc/systemd/system/multi-user.target.wants/shion-agent.service" ]]
    ;;
  enable)
    ln -sf "{root}/etc/systemd/system/shion-agent.service" "{root}/etc/systemd/system/multi-user.target.wants/shion-agent.service"
    ;;
  disable)
    rm -f "{root}/etc/systemd/system/multi-user.target.wants/shion-agent.service"
    ;;
  stop|kill)
    printf 'inactive\\n0\\n' > "$state_file"
    ;;
  restart|start)
    if [[ {crash_flag} == true ]]; then
      printf 'failed\\n0\\n' > "$state_file"
    else
      printf 'active\\n4242\\n' > "$state_file"
    fi
    ;;
  daemon-reload|reset-failed)
    exit 0
    ;;
esac
""",
        )

        raw_script = installation.script("https://panel.example.com")
        sandbox_script = (
            raw_script.replace("[[ ${EUID:-$(id -u)} -eq 0 ]]", "true")
            .replace("'/usr/local/bin/shion-agent'", f"'{root}/usr/local/bin/shion-agent'")
            .replace("'/etc/shion-agent'", f"'{root}/etc/shion-agent'")
            .replace("'/etc/shion-agent/config.yml'", f"'{root}/etc/shion-agent/config.yml'")
            .replace("'/var/lib/shion-agent'", f"'{root}/var/lib/shion-agent'")
            .replace("'/var/log/shion-agent'", f"'{root}/var/log/shion-agent'")
            .replace("'/etc/systemd/system/shion-agent.service'", f"'{root}/etc/systemd/system/shion-agent.service'")
            .replace("'/run/shion-agent-maintenance'", f"'{root}/run/shion-agent-maintenance'")
            .replace(
                "'/run/shion-agent-maintenance/operation.lock'",
                f"'{root}/run/shion-agent-maintenance/operation.lock'",
            )
            .replace(
                '"/etc/systemd/system/multi-user.target.wants/$SERVICE_NAME"',
                f'"{root}/etc/systemd/system/multi-user.target.wants/$SERVICE_NAME"',
            )
            .replace(
                "install -d -m 755 /usr/local/bin /etc/systemd/system",
                f'install -d -m 755 "{root}/usr/local/bin" "{root}/etc/systemd/system"',
            )
        )
        script_file = tmp / "sandbox-bootstrap.sh"
        script_file.write_text(sandbox_script)

        env = {
            **os.environ,
            "PATH": f"{bin_dir}:{os.environ.get('PATH', '')}",
        }
        return root, script_file, env

    def _bootstrap_body(self, binary_bytes: bytes, *, wrong_sha=False) -> str:
        digest = "0" * 64 if wrong_sha else hashlib.sha256(binary_bytes).hexdigest()
        manifest = {
            "version": "1.2.3",
            "published_at": "2026-11-28T00:00:00Z",
            "files": {
                "amd64": {
                    "key": "releases/1.2.3/shion-agent-linux-amd64-1.2.3",
                    "sha256": digest,
                    "size": len(binary_bytes),
                },
                "arm64": {
                    "key": "releases/1.2.3/shion-agent-linux-arm64-1.2.3",
                    "sha256": digest,
                    "size": len(binary_bytes),
                },
            },
        }
        payload_bytes = json.dumps(manifest, separators=(",", ":")).encode()
        return installation.shell_bootstrap(
            {
                "arch": "amd64",
                "release": {
                    "payload": base64.b64encode(payload_bytes).decode(),
                    "signature": base64.b64encode(b"s" * 64).decode(),
                },
                "config": "master_url: https://panel.example.com\ntoken: secret-token\n",
                "download_url": "https://s3.example.com/releases/1.2.3/shion-agent-linux-amd64-1.2.3?X-Amz-Signature=abc",
            }
        )

    def test_install_without_openssl_rollback_and_uninstall_in_sandbox(self):
        binary_bytes = b"#!/bin/sh\necho shion-agent-binary\n" * 4
        body = self._bootstrap_body(binary_bytes)

        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            root, script_file, env = self._build_sandbox(tmp, bootstrap_body=body, binary_bytes=binary_bytes)

            # 1. Fresh install succeeds without openssl and sets expected files & permissions.
            res = subprocess.run(
                ["bash", str(script_file), "-I", "--token", "valid_token_123"],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertEqual((root / "usr/local/bin/shion-agent").read_bytes(), binary_bytes)
            self.assertEqual(stat.S_IMODE((root / "usr/local/bin/shion-agent").stat().st_mode), 0o755)
            self.assertEqual(stat.S_IMODE((root / "etc/shion-agent/config.yml").stat().st_mode), 0o600)
            service_text = (root / "etc/systemd/system/shion-agent.service").read_text()
            self.assertIn("Type=simple", service_text)
            self.assertIn("LimitNOFILE=65536", service_text)

            # 2. Failed upgrade startup rolls back to previous binary.
            new_binary = b"NEW-CRASHING-BINARY" * 8
            body_2 = self._bootstrap_body(new_binary)
            _, crash_script, crash_env = self._build_sandbox(
                tmp, bootstrap_body=body_2, binary_bytes=new_binary, crash_start=True
            )
            crash_res = subprocess.run(
                ["bash", str(crash_script), "-I", "--token", "valid_token_123"],
                env=crash_env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertNotEqual(crash_res.returncode, 0)
            self.assertEqual((root / "usr/local/bin/shion-agent").read_bytes(), binary_bytes)

            # 3. Uninstall works even if the binary was already deleted (partial install cleanup).
            (root / "usr/local/bin/shion-agent").unlink()
            (root / "var/lib/shion-agent/state.db").write_text("state")
            (root / "var/log/shion-agent/agent.log").write_text("log")
            uninst = subprocess.run(
                ["bash", str(script_file), "-U", "--yes"],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(uninst.returncode, 0, uninst.stdout + uninst.stderr)
            for gone in (
                root / "usr/local/bin/shion-agent",
                root / "etc/shion-agent",
                root / "var/lib/shion-agent",
                root / "var/log/shion-agent",
                root / "etc/systemd/system/shion-agent.service",
            ):
                self.assertFalse(gone.exists(), f"{gone} should be removed")

            # 4. Second uninstall is idempotent and exits 0.
            uninst2 = subprocess.run(
                ["bash", str(script_file), "-U", "--yes"],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(uninst2.returncode, 0, uninst2.stdout + uninst2.stderr)

    def test_corrupted_download_sha256_rejected(self):
        binary_bytes = b"good-binary" * 8
        bad_body = self._bootstrap_body(binary_bytes, wrong_sha=True)
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            root, script_file, env = self._build_sandbox(tmp, bootstrap_body=bad_body, binary_bytes=binary_bytes)
            res = subprocess.run(
                ["bash", str(script_file), "-I", "--token", "valid_token_123"],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("SHA-256", res.stderr)
            self.assertFalse((root / "usr/local/bin/shion-agent").exists())

    def test_time_sync_warnings_do_not_block_install(self):
        binary_bytes = b"#!/bin/sh\necho shion-agent-binary\n" * 4
        body = self._bootstrap_body(binary_bytes)

        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            _, script_file, env = self._build_sandbox(
                tmp,
                bootstrap_body=body,
                binary_bytes=binary_bytes,
                ntp_synced="no",
                server_date="Mon, 01 Jan 2024 00:00:00 GMT",
            )
            res = subprocess.run(
                ["bash", str(script_file), "-I", "--token", "valid_token_123"],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("未完成 NTP 同步", res.stderr)
            self.assertIn("与主控相差", res.stderr)
            self.assertIn("请务必立即同步本机系统时间", res.stderr)

        with tempfile.TemporaryDirectory() as tmp_str:
            from datetime import UTC, datetime
            from email.utils import format_datetime

            tmp = Path(tmp_str)
            now_http = format_datetime(datetime.now(UTC), usegmt=True)
            _, script_file, env = self._build_sandbox(
                tmp,
                bootstrap_body=body,
                binary_bytes=binary_bytes,
                ntp_synced="yes",
                server_date=now_http,
            )
            res = subprocess.run(
                ["bash", str(script_file), "-I", "--token", "valid_token_123"],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertNotIn("未完成 NTP 同步", res.stderr)
            self.assertNotIn("与主控相差", res.stderr)
