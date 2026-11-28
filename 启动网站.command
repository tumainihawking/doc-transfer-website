#!/bin/zsh
cd "${0:A:h}" || exit 1
if ! command -v node >/dev/null 2>&1; then
  print '请先安装 Node.js 22.13 或更高版本：https://nodejs.org/'
  read '?按回车键退出…'
  exit 1
fi
if [[ ! -d node_modules ]]; then
  npm install || exit 1
fi
if [[ ! -d dist ]]; then
  npm run build || exit 1
fi
print '\n正在启动 HanTrans，浏览器地址：http://127.0.0.1:3210\n'
node scripts/launch.mjs
