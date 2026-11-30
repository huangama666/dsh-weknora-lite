# 企业知识库（WeKnora Lite）

在 Harness Web 中打开本机知识库，导入企业文档、建立索引，并通过对话检索资料。

## 安装

准备 Node.js 24、pnpm 和 DeepSeek Harness Web `0.2.2-rc.1`。在仓库根目录打包，用绝对路径将产物安装到 Web 配置。若使用 Harness 源码版，在 Harness 根目录用 `pnpm dsh` 代替下方的 `dsh`。

```sh
npm pack --ignore-scripts
dsh plugin --profile web add --ignore-scripts "$PWD/dsh-weknora-lite-local-0.2.2.tgz"
dsh web
```

如果当前 Web 进程未加载新插件，重启 Web 后再打开工作台。

## 首次使用

1. 在 Apple 芯片 Mac 上从侧栏打开「企业知识库」，选择「安装并连接」。安装会准备本机 WeKnora、Ollama、Qwen3 Embedding 0.6B 和 Qwen3 8B。原生构建需要 Apple Command Line Tools、Go 和 npm。缺少 Go、Node 或 Ollama 时使用 Homebrew。
2. 进入知识库，上传文档并等待索引完成，再尝试检索或问答。浏览器与 Harness Host 在同一台机器时，内嵌页使用内建 Lite 身份登录。
3. 如需在 Harness 对话里使用知识库工具，从 WeKnora 获取自己的 API Key 并配置为 `WEKNORA_API_KEY`。工具由 Tencent 的 `@wxg-prc-cpg/dsh-weknora` 提供。

WeKnora 监听本机 `127.0.0.1:8391`。SQLite 和导入文件写入 `~/.local/share/weknora-lite`，初始化日志写入 `~/.local/share/weknora-lite-setup.log`。

[install-native.sh](install-native.sh) 负责本机安装，[runtime.mjs](runtime.mjs) 负责发现和连接运行环境。

## 署名

黄啊码负责此 Harness 插件的打包与维护，微信号为 `ama-huangama`。
