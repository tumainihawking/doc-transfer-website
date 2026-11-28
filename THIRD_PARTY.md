# 开源依赖与资料

本网站的界面、任务管理、交互与转换集成代码自主编写，没有复制 GitHub 上现成转换网站的 UI 或业务代码。底层编解码使用以下开源工具，具体许可文本以安装目录中的版本为准。

| 工具 | 用途 | 项目及许可 |
| --- | --- | --- |
| React | 界面 | https://github.com/facebook/react · MIT |
| Vite | 开发与构建 | https://github.com/vitejs/vite · MIT |
| Lucide | 界面图标 | https://github.com/lucide-icons/lucide · ISC |
| Express | 本地 HTTP 服务 | https://github.com/expressjs/express · MIT |
| Multer | 文件上传 | https://github.com/expressjs/multer · MIT |
| Archiver | ZIP 下载 | https://github.com/archiverjs/node-archiver · MIT |
| Sharp / libvips | 图片编解码、尺寸与色彩处理 | https://github.com/lovell/sharp · Apache-2.0；libvips 及其各编解码依赖具有各自许可 |
| FFmpeg / ffprobe | 音视频转换与安全预检 | https://ffmpeg.org · Apple Silicon 构建由 https://www.osxexperts.net/ 提供，当前使用 9.1，二进制自报 GPL-3.0-or-later；安装来源及固定 SHA-256 见 `scripts/setup-media.mjs` 和 `.runtime/engines/darwin-arm64/manifest.json`，完整构建选项可执行 `ffmpeg -buildconf` 查看。其他自备构建的许可取决于启用组件。 |
| ag-psd | PSD 读取与单图层输出 | https://github.com/Agamnentzar/ag-psd · MIT |
| PDF.js | PDF 页面渲染 | https://github.com/mozilla/pdf.js · Apache-2.0 |
| pdf-lib | 创建 PDF | https://github.com/Hopding/pdf-lib · MIT |
| pdf2docx | PDF 转 Word 的版式分析 | https://github.com/ArtifexSoftware/pdf2docx · MIT |
| PyMuPDF / MuPDF | PDF 内容解析与图形提取 | https://github.com/pymupdf/PyMuPDF · AGPL-3.0 或 Artifex 商业许可证，以安装包许可为准 |
| python-docx | 生成可编辑 DOCX 段落、表格和图片 | https://github.com/python-openxml/python-docx · MIT |
| OpenCV / opencv-python-headless | PDF 图形与表格分析 | https://github.com/opencv/opencv-python · Apache-2.0，轮子所含组件以附带许可为准 |
| fonttools | PDF 字体信息处理 | https://github.com/fonttools/fonttools · MIT |
| @napi-rs/canvas | PDF / PSD 的 Canvas | https://github.com/Brooooooklyn/canvas · MIT |
| rawpy / LibRaw | 相机 RAW 解码 | https://github.com/letmaik/rawpy · MIT；LibRaw LGPL-2.1 / CDDL-1.0，含可选依赖时以轮子内的许可为准 |
| Pillow | RAW 解码后 PNG 输出 | https://github.com/python-pillow/Pillow · MIT-CMU |
| pillow-heif / libheif | HEIC / HEIF 编解码 | https://github.com/bigcat88/pillow_heif · BSD-3-Clause；当前 1.9.0 的本机轮子包含 libheif 1.23.7、libde265 1.1.3 和 x265 4.3，原生组件许可分别以轮子附带许可为准 |
| markdown-it-py / mdurl | Markdown 解析与 URL 语法处理 | https://github.com/executablebooks/markdown-it-py · MIT；https://github.com/executablebooks/mdurl · MIT |
| NumPy | RAW 像素数组 | https://github.com/numpy/numpy · BSD-3-Clause |
| Playwright | 开发阶段的浏览器检查 | https://github.com/microsoft/playwright · Apache-2.0 |

安装依赖后可直接查阅各个 `node_modules/<package>/LICENSE*` 和 `.venv` 中的发行包许可。重新分发含二进制的产品时，应一并履行对应版本的许可义务。

## RAW 验证样本

开发时使用 rawpy 测试目录中的 `RAW_KODAK_DC50_é.KDC` 验证 RAW 解码；本地副本为 `.runtime/verification/camera.raw`，仅用于测试，并没有出现在网站、构建产物或源代码资源中。

- 获取位置：https://github.com/letmaik/rawpy/tree/main/test
- 原始来源：https://www.rawsamples.ch
- 该样本许可：CC BY-NC-SA 4.0，见 rawpy `test/README.txt`。
- 如不需要验证，可删除该样本；不要将该测试图作为商业网站的展示素材。

## 实现参考

- FFmpeg 参数：https://ffmpeg.org/ffmpeg.html
- Sharp 输出 API：https://sharp.pixelplumbing.com/api-output/
- ag-psd 原始像素 API：https://github.com/Agamnentzar/ag-psd
- PDF.js Node 渲染示例：https://github.com/mozilla/pdf.js/tree/master/examples/node
- rawpy API：https://letmaik.github.io/rawpy/api/rawpy.RawPy.html

PDF 转 Word 使用固定版本的转换依赖，见 `requirements-word.txt`。pdf2docx 原维护方已停止主动维护；本项目自行实现任务集成、进度反馈、异常处理和 Word 分栏兼容修正，并保留实际转换测试。

HEIC 与 Markdown / TXT 文档转换的固定依赖见 `requirements-extra.txt`，通过 `npm run setup:extra` 安装。Markdown 解析关闭原生 HTML，输出按基础结构排版，不执行用户脚本或加载用户指定的本地 / 网络图片。新引擎沿用独立转换进程的资源上限。
