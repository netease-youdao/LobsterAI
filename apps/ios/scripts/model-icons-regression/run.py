#!/usr/bin/env python3
"""Run production resolver and environment-scoped URLSession store without a network connection."""
from pathlib import Path
import subprocess,tempfile
repo=Path(__file__).resolve().parents[2]
with tempfile.TemporaryDirectory(prefix='model-icons-regression-') as directory:
 root=Path(directory)
 for name in ['ModelIconCatalog.swift','ModelIconStore.swift']:
  code=(repo/'LobsterAI/Remote'/name).read_text()
  if name=='ModelIconStore.swift':code=code[:code.index('\nstruct ModelBrandIcon:')].replace('import SwiftUI','import Foundation')
  (root/name).write_text(code)
 (root/'AppConfiguration.swift').write_text((repo/'LobsterAI/App/AppConfiguration.swift').read_text())
 (root/'main.swift').write_text(Path(__file__).with_name('Harness.swift').read_text())
 subprocess.run(['xcrun','swiftc','-module-cache-path',str(root/'modules'),*map(str,root.glob('*.swift')),'-o',str(root/'tests')],check=True)
 subprocess.run([str(root/'tests'), str(Path(__file__).with_name('OnlineCatalogFixture.json'))],check=True)
