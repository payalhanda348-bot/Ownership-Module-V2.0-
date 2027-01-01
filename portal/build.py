#!/usr/bin/env python3
"""Builds portal/index.html: one self-contained file (ethers and the ABIs are inlined, so it works offline and from file://)."""
import json, pathlib
root = pathlib.Path(__file__).resolve().parent
repo = root.parent
abi = {k: json.load(open(repo / 'abi' / f'{n}.json')) for k, n in
       [('ver', 'ARCOSVerification'), ('core', 'ARCOSOwnership'), ('ag', 'ARCOSAgreements'), ('rt', 'ARCOSRights'), ('set', 'ARCOSSettlement'), ('ext', 'ARCOSOwnershipExt'), ('usd', 'MockStable')]}
ethers_js = (repo / 'node_modules/ethers/dist/ethers.umd.min.js').read_text()
html = f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ARCOS Ownership Module V2.0</title>
<style>{(root/'src/style.css').read_text()}</style></head>
<body>
{(root/'src/body.html').read_text().replace('<!--EXT-->', (root/'src/body2.html').read_text())}
<script>{ethers_js}</script>
<script>window.__ABI={json.dumps(abi, separators=(',', ':'))};</script>
<script src="deployment.js" onerror="void 0"></script>
<script>{(root/'src/app.js').read_text().replace('/*__EXT__*/', (root/'src/ext.js').read_text())}</script>
</body></html>"""
(root / 'index.html').write_text(html)
print('portal/index.html', len(html) // 1024, 'KB')
