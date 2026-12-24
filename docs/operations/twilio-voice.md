# 给 Roppo 团队打电话

这条通道默认关闭，接听英文来电。Twilio 用 [Gather](https://www.twilio.com/docs/voice/twiml/gather) 转写，Roppo 把每轮语音作为一条消息送进 Router。Router 可以回答，也可以把任务交给配置好的 Worker。团队回复经发件箱进入本次通话，Twilio 用 [Say](https://www.twilio.com/docs/voice/twiml/say) 读出来。提示音结束后可以追问。

## 先准备独立的演示实例

公开来电会触发模型请求和派工。用单独的系统用户、空工作区、独立的状态目录和有限额度的模型密钥。保留[示例](../../examples/config.twilio.json)中的只读来源、禁用浏览器和工作区网络、Worker 空工具列表以及 Router 的派工工具限制。不要接入私人工作区、真实客户资料、终端或个人连接器。来电显示可能被伪造，号码白名单只适合控制测试范围。

用 Node.js 22.19+，在包含本次更新的仓库根目录执行。首次安装需要网络。若已装过旧版本依赖，重新运行 `npm ci` 以安装 Twilio SDK。

```sh
npm ci
umask 077
mkdir -p .local/voice/workspace
cp -n examples/config.twilio.json .local/voice/config.json
touch .local/voice/voice.env
chmod 600 .local/voice/voice.env
```

在本地副本里把 `YOUR_CHAT_MODEL` 换成账户可用、支持工具调用和 JSON Schema 的模型 ID。示例使用 OpenAI Chat Completions，也可按[模型指南](../guides/models.md)更换兼容连接。示例包含 planner 和 reviewer，角色由这份实例配置指定。语音监听要求单一 `twilio-voice` 来源、`host` Router 和 `caller` 身份。每通电话独立绑定一个会话和管理范围，来电者不能管理团队。

## 本地隧道与环境变量

1. 注册 Twilio，在 [Console](https://console.twilio.com/) 的 **Phone Numbers → Manage → Buy a number** 购买支持 Voice 的号码，完成当地要求的身份或地址验证。保存该号码所属账户的 Auth Token。试用账号可能限制来电或播放额外提示，公开评审前要实测未验证号码能否呼入。
2. 安装并登录 [ngrok](https://ngrok.com/docs/getting-started/)，在单独终端运行以下命令。复制转发地址中的 HTTPS 域名，保持进程运行。

```sh
ngrok http http://127.0.0.1:4335 --inspect=false
```

3. 在本机编辑 `.local/voice/voice.env`，填入下表的值，每行写成 `变量名=值`。也可用服务管理器注入。不要提交、录屏或把这些值贴进 PR。已导出的进程变量优先于文件。

| 变量 | 如何填写 |
| --- | --- |
| `ROPPO_TWILIO_ENABLED` | 仅 `1` 开启。省略或设为 `0` 后重启即可关闭。 |
| `TWILIO_AUTH_TOKEN` | 拥有号码的账户或子账户的 Auth Token，用于校验 `X-Twilio-Signature`。无需 REST API Key。 |
| `ROPPO_TWILIO_NUMBER` | 购买的号码，E.164 格式，带加号和国家码，无空格。 |
| `ROPPO_TWILIO_CALLERS` | 测试时填自己的 E.164 手机号，多个以英文逗号分隔。公开评审时显式填 `*`，任何人均可呼入并消耗额度。 |
| `ROPPO_TWILIO_PUBLIC_ORIGIN` | 例如 `https://voice.example.org`，替换为真实公网地址。使用小写域名，不带路径、尾斜杠、查询参数或默认端口。 |
| `ROPPO_TWILIO_PORT` | 可省略，默认 `4335`。修改后同步修改隧道目标。 |
| `OPENAI_API_KEY` | 示例模型所用的密钥。换后端时对应修改 `apiKeyEnv` 和变量名。 |

4. 从仓库根目录启动。只转发语音监听端口 **4335**。**4334 是私有管理端口**，不要对外开放。启动输出可能含登录链接。

```sh
ROPPO_ENV_FILE="$PWD/.local/voice/voice.env" ./start.sh serve .local/voice/config.json
```

## 把号码接到 webhook

在 **Phone Numbers → Manage → Active numbers** 点开号码，进入 **Configure → Voice Configuration**，选择 Webhook 配置并保存。把下表的域名换成与环境变量完全一致的地址。

| 控制台字段 | 方法 | URL |
| --- | --- | --- |
| A call comes in | Webhook，HTTP POST | `https://voice.example.org/twilio/voice` |
| Call status changes | HTTP POST | `https://voice.example.org/twilio/voice/status` |

反向代理需保留 `/twilio/voice` 和所有子路径、原始表单与签名头。后续 `speech` 和 `wait` 回调路径由 TwiML 动态生成。无需手填，也不要加登录页或重定向。使用标准 Auth Token [签名校验](https://www.twilio.com/docs/usage/webhooks/webhooks-security)。临时隧道换域名时同时更新环境文件和控制台，重启实例。

## 验收与排错

- 本地可运行 `npx vitest run tests/twilio-voice.spec.ts`。测试使用临时签名和模拟模型，不占用电话或模型额度。
- 从允许的手机拨号。听到转写告知后说 “Ask the planner and reviewer to check an outdoor launch in the rain.” 等播报，再问 “What should I do first?”。确认追问仍在同一通电话。挂断后重拨，用不同问题确认没有串话。
- 在独立终端运行下面的命令，只在本人测试时查看。使用 `events` 核对转写、`tickets` 核对实际派工、`deliveries` 核对回复。发件箱的 `sent` 表示进入播报队列，是否听到必须用电话验证。

```sh
./start.sh status http://127.0.0.1:4334 .local/voice/state/access-token
```

| 现象 | 优先排查 |
| --- | --- |
| 没听到问候 | 查看 Twilio 的 Calls 日志和 Debugger，核对号码路由、HTTPS 证书、隧道和端口。 |
| 403 | 核对完整公网 URL、表单签名、账户 Auth Token、实际 From 和 To。不要关闭验签。 |
| 503 | 检查 Roppo 是否暂停、配置变更中、来源被停用或已绑定其他账户和号码。换号用新的独立状态目录。 |
| 一直等待 | 检查本地 `routerErrors`、Worker 状态、模型额度和工具调用支持。确认代理放行所有子路径。 |

## 评审期运行与回滚

- 使用固定 HTTPS 域名和不会休眠的主机，代理到同机回环端口。用服务管理器守护 Roppo 和隧道或反向代理，设置异常重启和开机启动。固定本次提交并提前完成安装与构建。可在仓库根目录运行 `npm run build:workspace` 后，使用 `node --import tsx src/cli.ts serve .local/voice/config.json` 启动服务，保留上面的环境文件变量和工作目录。
- 每通电话的播报队列只在一个进程内有效。使用单实例，避免评审期间重启或热更新。单次通话会话保留最多 5 分钟，最多 5 轮，单轮等待约 90 秒，每次播报截取前 600 个 Unicode 码点。最多同时保留 16 通。挂机通知或过期会清理会话，已受理的工作可能继续计费。重启后需重新拨号，旧结果不会在下一通电话里播放。
- 开放 `*` 后，从另一部未列入白名单的电话完整试拨。确认评委所在地区可拨、账户已解除试用限制、号码续费和模型余额充足。设置 Twilio 用量告警、模型预算和主机健康监测，定期从外线复测并检查失败日志，保持至官方评审结束。告警本身不会阻止超支。
- 这条通道没有请求录音。Twilio 处理音频，模型提供商会收到转写。Roppo 的本地状态会保存消息和任务记录。遵守来电告知、录制同意和数据保留要求，限制日志访问。
- 下线先在控制台解除号码的回调，等待通话结束，再关闭服务和隧道。无数据库表结构变更。回到旧版本时使用旧实例原配置和状态目录，保留演示数据备份，旧版本无法识别新来源类型。

录制时可使用[英文演示脚本](../guides/twilio-demo.md)。
