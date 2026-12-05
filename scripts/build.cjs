#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const srcDir = path.join(root, 'src');
const distDir = path.join(root, 'dist', 'NekoNTAntiRecall');

const FILES = ['clover.json', 'main.cjs', 'core.cjs', 'store.cjs', 'renderer.js'];

function main() {
  fs.mkdirSync(distDir, { recursive: true });
  for (const name of FILES) {
    const from = path.join(srcDir, name);
    if (!fs.existsSync(from)) throw new Error(`缺少源文件: ${from}`);
    fs.copyFileSync(from, path.join(distDir, name));
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'clover.json'), 'utf8'));
  console.log(`已同步 ${FILES.length} 个文件到 ${distDir}`);
  console.log(`插件 ${manifest.name} v${manifest.version} entry=${manifest.entry} rendererEntry=${manifest.rendererEntry}`);
}

main();
