# 踩坑速查

## IMS 智能擦除
- 字幕和图标使用同一 IMS 智能擦除系列：`VideoDetext` 与 `VideoDelogo`；不要自行实现视频修补算法
- IMS 智能擦除只接受 MP4，输入/输出 OSS Bucket 必须与 IMS 任务同地域
- `VideoDelogo` 自动识别的是系统图标库中的互联网平台 Logo、广告水印和电视台台标，不等于任意贴纸通用擦除
- 已知 Logo 区域可传 `Boxes`，最多两个归一化矩形；未知平台 Logo 默认使用 `LogoModel=internet` 自动识别
- 所有 IMS 必须在 Wan 前完成且默认只调用一次；已知固定 Logo 的实测归一化 `Boxes` 必须在首次提交时直接传入
- IMS 结果仍有残留时只汇报，未经用户明确要求不得再次调用 IMS
- Wan 后只允许抽帧、ASR、时长和音色验收，禁止对 Wan 输出或成片再次调用 IMS
- 整帧平台结束页是场景，不是普通叠加水印；应在首次 Wan prompt 中排除，结果仍保留时只汇报，未经用户明确要求不得重生成
- 每个 IMS `job_id` 提交后立即写入状态文件；网络中断只恢复查询，禁止重复提交付费任务

## 场景分段
- `-ss` 在 `-i` 前 + `-c copy` 是关键帧级切割，**不精确**，会引入跨场景残帧
- 必须 `-ss` 在 `-i` 后 + `-c:v libx264` 重编码才是帧级精确
- 时间戳对齐帧率倍数（30fps → 用 14.0/14.2 等，不用 14.1）
- 仅用 scene detection 不够，必须逐秒抽帧肉眼验证边界

## 多帧内容分类
- 默认每段均匀抽取 8 帧并交给 `qwen3-vl-plus`，不要只靠首/中/尾三帧判断
- 只在全部抽样证据一致确认没有露脸说话时标为 `narration`
- 同段包含口播与旁白，或任何证据冲突/不确定时标为 `mixed`；`mixed` 完全按口播走 Wan 直出
- 分类是 Qwen-VL 多帧语义判断，不假装具备精确声画同步检测能力

## ASR
- sensevoice-v1 需要公网可访问的音频 URL，不能传本地路径
- 凭证只能来自当前任务环境中的五项必需变量；禁止读取配置文件或其他进程环境
- 变量缺失/为空或明确鉴权失败时，暂停当前步骤并请用户重新提供完整五项变量；代码、参数、依赖、网络或其他非鉴权错误直接说明真实原因，不得重新索取变量
- 错误修复后也不自动重试；只有用户明确要求时才重试其指定步骤，已返回 task_id 的付费任务只能继续原任务
- 粗粒度 ASR 只给 3 个大块（整句），细粒度需要分段提交

## wan3.0 Prompt
- **R2V 模式不要写 T2V 式全场景描述**，模型已有参考视频
- 多子片段必须逐个列举替换指令，笼统写"将参考视频中的人物替换"会导致部分场景替换失败
- 多产品参考图必须指明每张图对应视频中的哪个物品
- "去掉原视频所有说话声"→ 模型会删除所有音频包括新话术，**禁止使用**
- "从第1秒说到第9秒"→ 字间留白不自然，**禁止使用**
- 口播或混合场景把完整新台词嵌入 prompt，由 Wan 3.0 直出声音和嘴型；禁止先做 TTS
- 同一说话人的所有口播/混合段必须引用同一份 `reference_audio`；只写“男声”不能保证跨段音色一致
- 带原声的 reference_video 用于语速、停顿和口型，reference_audio 用于声纹；prompt 必须明确来源映射，避免原女声抢回音色
- 声音锚点中的文字只是样本，必须明确禁止复述，否则短片段可能延长到锚点时长并泄漏示例句
- 每个 segment 默认只提交一个 seed；短片段出现女声、人物回退或时长异常时只汇报，未经用户明确要求不得补交候选
- 最终成片禁止回退到未带 reference_audio 的历史输出，即使该片段单独听起来可用
- 旁白场景的 Wan prompt 不写台词，生成视觉后再用 TTS 替换旁白

## TTS
- TTS 只用于明确的纯旁白场景，不用于口播或混合场景
- 音色选择必须在分流前完成；口播/混合的声音锚点与纯旁白 TTS 共用同一 `voice_profile`
- 默认从 `qwen-audio-3.0-tts-plus基础音色.xlsx` 检索，模型固定为 `qwen-audio-3.0-tts-plus`
- 必须用 `dashscope.audio.http_tts.http_speech_synthesizer.HttpSpeechSynthesizer`
- 单次 TTS 直接使用 `voice_profile.tts.rate`，默认 1.0；禁止先试合成再测时长重生成
- TTS 比视频长或短太多时只汇报，未经用户明确要求不得改文本、改 rate 或重新合成
- 严禁 ffmpeg atempo 变速，只用 speech_rate 控制

## 音色克隆
- voice-enrollment API: POST `/api/v1/services/audio/tts/customization`
- model=voice-enrollment, target_model=qwen-audio-3.0-tts-plus
- 参考音频推荐 10-20s，最长 60s，须有清晰人声无背景音
- 返回 voice_id 后，HttpSpeechSynthesizer 的 model 必须与 target_model 一致
- 创建音色免费，仅按合成字符计费

## 音频拼接
- 各段音频参数不一致（sample_rate/channels 不同）→ `-c copy` 拼接后播放器间歇性无声
- 必须统一为 44100Hz + 立体声 + AAC 后再拼接
- loudnorm 统一响度（默认 -24 LUFS），否则段间音量跳变
- `-shortest` 会截断视频到音频长度，TTS 短时画面丢失，**禁止使用**
- 正确做法：TTS 短则 `apad=pad_dur` 补静音，TTS 长则缩短文本

## 任务提交
- 禁止依赖 wan3-video-studio 或 localhost 转发；通过 DashScope SDK 直连 Wan 3.0
- 整条流水线默认只执行一遍；每个 segment 只提交一个 Wan 任务，验收失败不自动补跑
- 多任务串行提交（间隔 5s），并行会耗尽 OSS 连接池（Bad file descriptor）
- 每个 task_id 返回后立即持久化；本地进程或网络中断后只运行 `resume_wan3_tasks.py` 恢复轮询，提交 0 个新任务
- reference_video ≤15s，超长须先裁剪
- PNG 带透明通道会报 400，须 Pillow 转 RGB+JPEG
- duration=-1 自适应，ratio="adaptive" 按参考图画幅
