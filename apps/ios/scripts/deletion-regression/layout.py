#!/usr/bin/env python3
"""Check production context-menu geometry without a simulator or account."""
from pathlib import Path
import subprocess
import tempfile

repo = Path(__file__).resolve().parents[2]
source = (repo / 'LobsterAI/Remote/RemoteSessionListMenu.swift').read_text()
layout = source[source.index('struct RemoteSessionListMenuLayout {'):source.index('struct RemoteSessionListMenuOverlay:')]
checks = r'''
import Foundation
import CoreGraphics
// LAYOUT
func check(_ value: @autoclosure () -> Bool, _ message: String) {
    if !value() { fatalError(message) }
}
let bounds = CGRect(x: 0, y: 0, width: 375, height: 700)
let top = RemoteSessionListMenuLayout.resolve(anchor: CGRect(x: 16, y: 100, width: 275, height: 48), bounds: bounds, menuSize: CGSize(width: 180, height: 57))
check(!top.isAbove && top.menu.minY == 160, "prefer below with twelve-point gap")
let bottom = RemoteSessionListMenuLayout.resolve(anchor: CGRect(x: 16, y: 630, width: 275, height: 48), bounds: bounds, menuSize: CGSize(width: 180, height: 57))
check(bottom.isAbove && bottom.menu.maxY == 618, "bottom row must flip above")
// Exercise short viewports, offscreen rows, large text and narrow drawer widths.
for width in [240.0, 320, 375, 768] {
    for height in [160.0, 320, 700] {
        for y in [-30.0, 0, 80, height - 40, height + 20] {
            for menuHeight in [57.0, 140, 300] {
                let area = CGRect(x: 0, y: 0, width: width, height: height)
                let result = RemoteSessionListMenuLayout.resolve(
                    anchor: CGRect(x: 16, y: y, width: width * 0.82 - 32, height: 90),
                    bounds: area, menuSize: CGSize(width: 340, height: menuHeight))
                check(area.contains(result.row) && area.contains(result.menu), "pair must fit viewport")
                check(!result.row.intersects(result.menu), "menu must never obscure target")
                check(result.row.minX == result.menu.minX && result.menu.maxX <= result.row.maxX,
                      "menu must remain inside drawer and align with row")
                check(abs((result.isAbove ? result.row.minY - result.menu.maxY : result.menu.minY - result.row.maxY) - 12) < 0.01,
                      "keep spacing when shifting the pair")
            }
        }
    }
}
print("Context-menu layout passed: below/above, 180 viewport/anchor/large-text combinations.")
'''.replace('// LAYOUT', layout)
with tempfile.TemporaryDirectory(prefix='list-menu-layout-') as temp:
    root = Path(temp)
    (root / 'main.swift').write_text(checks)
    subprocess.run(['xcrun', 'swiftc', '-module-cache-path', str(root / 'modules'),
                    str(root / 'main.swift'), '-o', str(root / 'checks')], check=True)
    subprocess.run([str(root / 'checks')], check=True)
