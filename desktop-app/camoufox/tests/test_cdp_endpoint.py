# -*- coding: utf-8 -*-
"""CDP 复用模式（ego lite / 外部 Chrome）的端点解析回归。

背景：BOSS 对 Camoufox 频繁启动会判环境异常（code 37），而用户真实浏览器
（ego lite）里的会话是正常的。open_browser 因此支持「连外部 CDP」——
这里只钉住端点解析，保证换端口/写文件/环境变量三种写法都能被认出来。
"""
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from platforms.common import _cdp_endpoint  # noqa: E402


def test_env_wins_and_port_expands(monkeypatch=None):
    os.environ['BOSSCLAW_CDP_ENDPOINT'] = '9333'
    assert _cdp_endpoint() == 'http://127.0.0.1:9333'
    os.environ['BOSSCLAW_CDP_ENDPOINT'] = 'http://127.0.0.1:9334/'
    assert _cdp_endpoint() == 'http://127.0.0.1:9334'


def test_ws_endpoint_passthrough():
    os.environ['BOSSCLAW_CDP_ENDPOINT'] = 'ws://127.0.0.1:9333/devtools/browser/abc'
    assert _cdp_endpoint().startswith('ws://')


def test_empty_means_camoufox_path():
    os.environ['BOSSCLAW_CDP_ENDPOINT'] = '   '
    # 文件不存在 → 空串 → 调用方继续走 Camoufox
    target = Path.home() / '.bossclaw' / 'cdp-endpoint'
    if not target.exists():
        assert _cdp_endpoint() == ''
    os.environ.pop('BOSSCLAW_CDP_ENDPOINT', None)


def test_open_browser_has_cdp_branch():
    src = (Path(__file__).resolve().parents[1] / 'platforms' / 'common.py').read_text(encoding='utf-8')
    assert 'cdp = _cdp_endpoint()' in src
    assert 'connect_over_cdp' in src
    # CDP 模式下绝不能关掉用户浏览器：关闭动作只能是 pw.stop()
    assert 'browser.close()' not in src.split('def _cdp_page')[1].split('@contextmanager')[0]


if __name__ == '__main__':
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            fn()
            print('PASS', name)
    print('全部通过')
