---
name: viral-video-replication
description: "爆款视频复刻全流程。将现有爆款短视频拆解为多片段，替换人物和商品，以统一音色生成同风格新视频。覆盖IMS字幕/图标擦除、场景分段、ASR、qwen3-vl-plus密集抽帧分析、wan3.0视频生成、Qwen-Audio TTS、音频后处理和拼接。当用户说'复刻视频''爆款复刻''翻拍''换人换产品''视频换脸''replicate video'时触发。"
metadata:
  version: "1.5.0"
---

# 爆款视频复刻

## 单次执行原则

- 默认整条流水线只执行一遍：每个步骤一次、每个 segment 一次 Wan 生成、每段纯旁白一次 TTS 合成、最终只拼接一次。
- 禁止自动生成 A/B 候选、追加 seed、补跑、返工、重新擦除、重新合成、重新生成或重新拼接。用户对成本和首次任务的授权，不等于授权任何第二次执行。
- 验收只负责记录和汇报问题。发现字幕、Logo、平台页、人物回退、音色漂移、漏字、重复、时长或嘴型问题时，保留现有结果并向用户说明；只有用户明确指令重做具体步骤或具体 segment 后，才允许再次执行。
- 已取得同一个 `task_id` 后继续轮询、恢复轮询或下载该任务结果，属于完成原任务，不属于第二次执行；不得因此创建新的云端任务。
- 在尚未取得 `task_id` 时发生上传、DNS、参数、代码或服务错误，说明真实原因并暂停；不得修复后自动再次提交，除非用户明确要求重试。

## 第一动作：检查完整环境变量

读取本 `SKILL.md` 后，**第一项实际动作必须检查当前执行环境中的以下五个变量**。在完成这项检查前，不得收集视频素材、读取项目文件、检查其他依赖、运行脚本或发起任何网络请求。

- `DASHSCOPE_API_KEY`
- `OSS_ACCESS_KEY_ID`
- `OSS_ACCESS_KEY_SECRET`
- `OSS_BUCKET`
- `OSS_ENDPOINT`

检查时只判断变量是否存在且非空，绝不输出、复述或记录变量值。

- 如果五项全部存在且非空，继续后续流程。
- 如果任意一项缺失或为空，立即暂停当前步骤，在**当前对话窗口**向用户索取上述五项完整环境变量；即使只缺一项，也必须请用户重新提供完整五项。用户提供后，将它们仅注入当前任务后续子进程的环境，重新检查五项，再从暂停处继续。
- 如果脚本、API 调用、上传、轮询或验证执行出错，先根据错误证据分类：
  - 只有明确属于环境变量或鉴权问题时（如变量缺失/为空、InvalidApiKey、InvalidAccessKeyId、SignatureDoesNotMatch、鉴权 401/403），才暂停当前步骤，并在当前对话窗口请用户重新提供完整五项环境变量。
  - 代码、参数、依赖、补丁、普通网络、服务限流或其他非鉴权错误，必须向用户说明真实错误原因并暂停，不得重新索取环境变量，也不得自动重试。
  - 用户明确要求重试后，只能重试其指定的失败步骤；已经返回 `task_id` 的付费任务只能继续轮询原任务，禁止重复提交。
- 凭证问题只暂停当前步骤，**不得结束或放弃整个任务**。如果用户尚未提供新变量，保持等待用户输入。
- 禁止从 `.env`、配置文件、Keychain、其他进程、其他项目、日志或任何其他代码中读取或推断这些值。禁止使用 `ps`、`pgrep` 或其他进程环境提取方式，也不得为上述变量提供默认值。
- 不得在终端里交互式索取秘密。优先使用当前客户端的用户输入请求能力；没有专用能力时，直接在当前对话中询问。收到后不得回显变量值或将其写入文件。

附带脚本仅在确认属于环境变量或鉴权问题时，使用退出码 `78` 和标准错误标记 `ENV_INPUT_REQUIRED` 把控制权交还给对话代理。其他错误使用普通非零退出码并输出不含密钥值的真实原因。

将一条现有爆款短视频中的人物/商品替换为目标对象，生成同风格新视频。

## 输入要求

用户须提供：
- **原视频**：待复刻的源视频文件
- **替换人物参考图**：1-10张目标人物照片
- **替换商品参考图**（可选）：目标商品的包装盒/单品图
- **音色偏好**（可选）：默认根据替换人物的形象自动选择匹配的标准音色；只有人物特征无法判断、用户明确指定音色或需要克隆本人音色时才询问

## 流水线总览

```
原视频 → [1]IMS字幕/图标擦除 → [2]场景分段 → [3]ASR + qwen3-vl-plus密集抽帧
→ [4]统一音色档案 + 声音锚点 → [5]分类
                                  ├─ 口播 → [6a]wan3.0直出(人物+台词+嘴型+声音)
                                  ├─ 混合 → [6a]与口播完全相同
                                  └─ 纯旁白 → [6b]wan3.0(仅视觉) + [4]同音色TTS
→ [7]音频统一 → [8]拼接成片
```

## Step 0: 环境检查

```
前置条件:
- ffmpeg 已安装
- 第一动作中列出的五项环境变量已从当前执行环境读取并确认非空
- `alibabacloud_ice20201109`、`oss2>=2.19.1`、`openpyxl` 已安装
- DashScope Python SDK ≥1.25.17，支持 `qwen3-vl-plus`、`HttpSpeechSynthesizer`、`dashscope.VideoSynthesis` 和 `wan3.0-video`

OSS 上传/下载统一使用 S3 path-style（bucket 位于 URL path，不依赖 bucket DNS/虚拟主机）。这只改变对象存储请求地址和签名的 canonical URI，不替代 IMS/ICE 的 RAM AccessKey/Secret 鉴权；IMS 仍通过同一地域的 `ice.<region>.aliyuncs.com` 调用 `VideoDetext` 与 `VideoDelogo`。
```

禁止依赖 wan3-video-studio 或 localhost 转发。使用 `scripts/submit_wan3_direct.py` 通过 DashScope SDK 直连 Wan 3.0；本地媒体先上传 OSS，再把签名 URL 作为 `media` 输入。

## Step 1: IMS 智能擦除

```bash
python scripts/erase_video_ims.py <input_video> <output_video> --mode both --logo-model internet
```

- 只使用阿里云 IMS 智能擦除，不自行设计修补、遮盖或视频 inpainting 算法。
- 字幕与图标属于同一 IMS 智能擦除系列：字幕调用 `VideoDetext`，图标/平台水印调用 `VideoDelogo`。
- 默认先去字幕、再去互联网平台 Logo；可用 `--mode subtitle|logo|both` 和 `--logo-model internet|tv|internet,tv` 调整。
- `VideoDelogo` 通过系统内置图标库自动识别短视频平台、网络媒体或电视台 Logo。可选 `--boxes` 只用于已知固定区域，最多两个归一化矩形框。
- **所有 IMS 调用必须在 Wan 之前完成且默认只调用一次。** 在唯一一次 IMS 提交前先抽帧识别已知固定 Logo 区域，需要时把实测归一化 `--boxes` 直接写入这一次 `VideoDelogo` 请求。
- 前置 IMS 下载后可密集抽帧验收，但发现残留时只汇报，不自动再次调用 IMS；只有用户明确要求重新擦除后才允许第二次执行。
- Wan 生成后只做抽帧、ASR、时长、人物和音色验收，禁止把 Wan 候选、拼接成片或最终视频再次送入 IMS，也禁止本地遮盖或自制 inpainting。
- 占满整帧的平台结束页、账号页或品牌卡属于视频场景，不是普通叠加水印。应在首次分段与首次 Wan prompt 中把该场景排除；结果仍保留时只汇报，未经用户明确要求不得重生成该 segment。
- IMS 官方没有承诺通用移除任意静态/动态贴纸。非平台 Logo 的贴纸不得假装已经支持；应明确标为需要单独评估或请求干净源视频。
- 仅接受 MP4。输入、输出 OSS Bucket 与 IMS 必须同地域；图标擦除使用官方开放地域。
- 脚本把 `job_id` 立即写入 `.ims-job.json`；中断后恢复轮询已有任务，禁止重复提交付费任务。

## Step 2: 场景分段

```bash
python scripts/scene_detect.py <input_video> <output_dir>
```

1. ffmpeg scene 检测：`select='gt(scene,0.25)',showinfo` 获取切换时间点
2. **逐秒抽帧验证**每个边界（关键！秒级不够精确）
3. **帧级切割**：`-ss` 放 `-i` 后面 + `-c:v libx264` 重编码，时间戳对齐帧率倍数
4. 保证每个场景完整归属一个 segment，不劈场景
5. 每段 < 15s（wan3.0 参考视频上限）

输出：`seg{N}.mp4` + `segments.json`（含时间戳和时长）

## Step 3: 内容分析

对每个 segment 执行：

**ASR 转写**（整段视频做一次即可）：
```bash
python scripts/asr_transcribe.py <audio_file>
```
- sensevoice-v1，上传 OSS 获取签名 URL → POST transcription API → 轮询

**视觉理解**（密集抽帧 + `qwen3-vl-plus`）：
```bash
python scripts/analyze_segments.py <segments_dir> <analysis_json> \
  --frames 8 --model qwen3-vl-plus --transcript-json <asr_json>
```

- 默认对每段在整个时长内均匀抽取 8 帧，而不是只取首/中/尾；可按内容复杂度在 4-20 帧之间调整。
- 把带时间标签的多帧按顺序一次性交给 `qwen3-vl-plus`，同时提供该段 ASR。
- 输出场景、人物、动作、商品、机位、子片段，以及 `talking_head|narration|mixed` 判断证据。
- 此处是多帧语义判断，不增加嘴唇关键点、SyncNet 或 Active Speaker Detection 等复杂分类器。
- 无法解析模型 JSON、证据冲突或置信不足时，必须保守标为 `mixed`。

## Step 4: 统一音色档案与声音锚点

在视频路线分流前，按**说话人角色**选择一次音色。一个角色只创建一份 `voice_profile.json`，口播、混合和纯旁白全部共用。

### 4a. 从基础音色表选择

默认模型固定为 `qwen-audio-3.0-tts-plus`。Qwen-Audio 基础音色表（xlsx）用 `--catalog <路径>` 传入，或预先设置环境变量 `QWEN_VOICE_CATALOG`。

```bash
python scripts/select_voice_profile.py \
  --gender 男 --age 35 --traits "自然,可信,沉稳" --scene "日常对话" \
  --output <voice_profile_json>
```

- 根据替换人物参考图中的年龄、性别、气质和内容场景检索音色表，不机械沿用原视频音色。
- 只有人物特征无法判断、用户明确指定音色或要求克隆本人音色但缺样本时才询问。
- `voice_profile.json` 必须记录 `model`、`voice`、表格来源、人物匹配条件和候选，供全部片段复用。

### 4b. 生成口播声音锚点

```bash
python scripts/tts_synthesize.py anchor \
  <voice_profile_json> "一段五到十五秒的自然普通话锚点文本" <voice_anchor.wav>
```

- 锚点使用该 `voice_profile` 生成，要求清晰、单人、无音乐、5-15 秒。
- 脚本把锚点绝对路径、时长和 SHA-256 写回 `voice_profile.json`。
- 口播与混合段把这份锚点作为 Wan 的 `reference_audio`；纯旁白段用同一 `model + voice` 合成 TTS。
- 锚点只合成一次；长度或音质不合格时保留证据并汇报，未经用户明确要求不得改文案后再次合成。

### 4c. 可选声音克隆

仅当用户明确要求克隆其声音时，使用 10-20 秒清晰干声样本：

```bash
python scripts/tts_synthesize.py clone <audio_sample> <voice_profile_json> [prefix]
```

- `voice-enrollment` 的 `target_model` 默认也是 `qwen-audio-3.0-tts-plus`，必须与后续合成模型一致。

## Step 5: 分段分类与保守路由

根据 Step 3 的多帧分析结果，将每段标记为：

| 类型 | 判定标准 | 处理策略 |
|---|---|---|
| **口播 `talking_head`** | 多帧证据明确显示画面人物持续或主要在说话 | 不使用 TTS；把改写后的完整台词和统一声音锚点交给 Wan 3.0 |
| **纯旁白 `narration`** | 所有抽样证据一致确认无人露脸说话，声音明确来自画外 | Wan 3.0 只做视觉替换；再用统一音色档案生成 TTS |
| **混合 `mixed`** | 同段既有露脸说话又有旁白/非说话画面，或证据存在疑问 | **完全按口播处理**，由 Wan 3.0 直出声音和嘴型，不使用 TTS |

**关键**：只有明确的纯旁白才走 TTS。任何露脸说话证据、混合内容或不确定性都走 Wan 口播路线。

### 纯旁白 TTS

仅对 Step 5 标记为 `narration` 的片段执行：

```bash
python scripts/tts_synthesize.py generate \
  <voice_profile_json> <text> <video_duration> <output_audio>
```

**关键约束**：
- 使用 `dashscope.audio.http_tts.http_speech_synthesizer.HttpSpeechSynthesizer`
- 模型默认 `qwen-audio-3.0-tts-plus`；`voice` 必须来自同一模型的基础音色或复刻音色
- 只进行一次 TTS 模型调用；`rate` 直接读取 `voice_profile.tts.rate`，默认 1.0，不先试合成再重生成
- **TTS 必须比视频短约 1s**，不够用 `apad=pad_dur` 补静音
- 严禁 ffmpeg atempo 变速
- 单次 TTS 结果过长或过短时只汇报，不自动改文本、改 `rate` 或重新合成；等待用户明确指令

## Step 6: Wan 3.0 直连生成

通过 DashScope SDK 直连提交，不经过本地工作室：

```bash
python scripts/validate_voice_anchor_usage.py <config_json> --expected-audio <voice_anchor> --manifest <anchor_manifest_json>
python scripts/submit_wan3_direct.py <config_json>
```

提交前只校验一次同一说话人的全部口播与混合任务是否引用同一份声音锚点。每个 segment 在配置中只能有一个 Wan 任务和一个 seed。校验通过后提交一次；任务一旦返回 `task_id`，必须持久化状态。若本地进程、DNS 或普通网络中断，只恢复已有任务，禁止重新提交：

```bash
python scripts/resume_wan3_tasks.py <state_json> --output-dir <output_dir>
```

### 6a. 口播与混合场景

1. 不生成 TTS，也不预先替换原视频音轨。
2. 上传擦除字幕后的原视频段作为 `reference_video`，上传人物/商品参考图作为 `reference_image`。
3. 同一说话人的所有口播与混合段必须共享 Step 4 生成的不可变 `reference_audio`；从第一次提交到最终选片始终使用同一路径、同一文件哈希。
4. 带原声的 `reference_video` 与声音锚点必须同时输入：原视频声音只用于语速、停顿、分句起止和口型节奏，`reference_audio` 只用于声音身份、音色、音高区间和共鸣。
5. prompt 同时写清逐子片段的视觉替换指令、改写后的完整台词、自然普通话表达及嘴型同步要求，并明确“声音锚点只是声纹样本，禁止复述其中示例文本”。
6. 由 Wan 3.0 直接生成新人物、新台词声音与匹配嘴型。
7. 参数：resolution=720P, ratio=adaptive, duration=-1, audio=True, prompt_extend=False。

#### 口播/混合单次生成与验收

- 每个 segment 默认只生成一次，禁止自动创建多个 seed、A/B 方案或备用候选。
- 声音锚点是软约束，单次结果仍可能出现音色漂移；不能只凭配置正确就判定结果合格，但验收不授权重新生成。
- 提示词使用明确来源映射：人物外观只取人物图；声音身份只取声音锚点；动作、语速、停顿和口型节奏只取带原声参考视频；最终文字只取改写台词。
- 对唯一结果执行一次四项验收：ASR 与目标台词、视频时长、密集抽帧中的人物/服装/商品、声音合理范围与锚点听感。音高只能作为粗筛，不能替代听感判断。
- 发现锚点示例句泄漏、漏字、改词、重复、原人物/服装回退或声线不符时，保留该结果并向用户报告；未经用户明确要求不得淘汰后补生成。
- 提交前生成的锚点 manifest 作为本次任务证据；拼接前只读取该 manifest 核对，不再次运行校验脚本。

### 6b. 旁白场景

1. 上传擦除字幕后的原视频段作为 reference_video
2. Wan 3.0 prompt 只写视觉替换指令，不写旁白台词
3. 生成时 `audio=False`，避免模型生成与后续 TTS 冲突的声音
4. 生成完成后执行 Step 5 的纯旁白 TTS，把同一 `voice_profile` 合成的旁白替换到视频音轨

### R2V Prompt 规则

- 视觉部分只写替换指令，不重复描述模型已从参考视频看到的场景细节
- **多子片段必须逐个列举**：如"跑步机上的人物整体形象→参考图、草坪上拉伸的人物整体形象→参考图"
- **多产品参考图指明对应**："左手包装盒→产品图1、右手小包装→产品图2"
- 口播和混合场景必须写入改写后的完整台词，并要求人物自然说出、嘴型同步
- 口播和混合场景使用带原声的参考视频保持节奏和口型；同时输入统一声音锚点，并写清视频原声不提供声纹、锚点文本不属于最终台词
- 旁白场景禁止把旁白台词写进 Wan prompt
- **禁止**写"去掉原视频说话声"和精确时间指令（导致留白）

## Step 7: 音频后处理

对旁白段（6b 的输出）：

1. 将 TTS 音频替换到 wan3.0 生成的视频上
2. TTS < 视频时长 → `apad=pad_dur` 补静音
3. TTS > 视频时长 → 只报告时长不匹配，未经用户明确要求不改话术、不改 rate、不重新合成（**绝不截断视频**）

口播与混合段保留 Wan 3.0 直出的音轨。对所有段统一音频：
```bash
python scripts/audio_normalize.py <input_dir> <output_dir>
```
- loudnorm 统一响度（I=-14:TP=-1:LRA=11）
- 统一参数：44100Hz, 立体声, AAC 192kbps
- 响度统一不会修复音色漂移；单次结果的音色问题只在验收报告中记录

## Step 8: 拼接成片

```bash
python scripts/assemble_final.py <segments_dir> <output_video>
```

- ffmpeg concat demuxer（`-c copy`，因音频已统一）
- 验证最终时长、各段完整性、全片 ASR、音视频规格和最终文件哈希
- 成片验收不调用 IMS；发现字幕、Logo、平台页面或其他问题时只汇报，未经用户明确要求不得重生成 segment 或重新拼接
- 最终交付前确认所有口播与混合段的单次结果都使用同一声音锚点；纯旁白来自同一 `voice_profile`，不得混入其他音色或无锚点历史片段

## 成本估算（720P）

| 环节 | 单价 | 44s视频成本 |
|---|---|---|
| wan3.0 生成 | ¥0.6/秒 | ¥25.9 |
| IMS 智能擦除 | 按 IMS 订阅/用量计费 | 提交前按账号套餐确认 |
| ASR + qwen3-vl-plus + TTS | 按量 | 以实际调用量为准 |
| **合计** | | **生成前根据片长、segment 数和 IMS 套餐重新估算** |

## 踩坑速查

详见 [references/gotchas.md](references/gotchas.md)
