<!-- Product intent and design rationale. Not an executable implementation spec. Changes follow docs/constitution.md. -->

# BeliefLoop — Product Vision & Design Rationale

**v0.5 · 产品愿景、思考路径与 POC 设计基线（Gate 1 审查后）**

这份文档的目的不是提前定义所有技术实现，而是保存 BeliefLoop 从真实问题出发、逐步推导出产品 mental model 与架构的过程。让人和 Agent 即使没有参与早期讨论，也能理解每个元素为什么存在、它解决了什么矛盾、下一步不能丢掉什么。

本文是当前产品意图和 POC 验收目标的唯一设计基线；**不是最终技术 Spec，也不是已实现的系统说明。** §2–10 的字段、协议、流程描述是已经达成共识的逻辑语义及示意合同，具体 schema、API、存储、算法与实现验收将在 POC 的独立任务 Spec、可执行 contracts 和 tests 中逐步确定。不能把示意代码当作已定 API，也不能因为实现困难而静默改变产品意图。批准的约束见 [constitution.md](constitution.md)，模块和实现状态见 [architecture.md](architecture.md)。

[BeliefLoop 概念主页](https://context-radar-lab.naturaltruffle9.chatgpt.site/) 负责展示概念；本仓库负责保存设计认知与后续实现。本文案例、ID 和代码片段均为示意，不代表已接入真实内部系统。

## 1. 背景：我们为什么要做 BeliefLoop？

### 1.1 出发点：真实的组织协作成本

Hackfest 的主题是 Work Smarter / 内部效率革命。目标是利用 Dify、现有工具、外部 API 或其他 AI 技术，解决重复发生、持续耗费团队时间的内部问题。工具只是手段，业务成效才是目标。

一个具有代表性的场景：Dify 企业版依赖社区版的基础服务，并在其上做扩展。共享业务对象、数据结构或行为契约的变化，可能影响两个产品的不同实现路径。团队 A 修改了共享服务的一项要求，但团队 B 未必及时知道这项变化，也可能根据自己的业务范围作出合理的不同实现。如果真正的遗漏在很久以后才暴露，成本可能从简单修改扩展为数据修复、历史兼容和跨团队沟通。

关键问题不是所有产品线必须写同样的代码。真正困难的是团队是否理解：为什么需要一致、哪些范围需要一致、哪些差异是刻意的、哪些情况还缺证据。

下文以脱敏、简化的 Account 契约示例说明机制，不公开真实内部实现、提交、人员或数据。

### 1.2 设计演进：从跨产品差异到持续学习的认知系统

以下是对早期讨论的**论证路径重建**，按想法之间的因果关系排列，并非逐字聊天记录或精确日期日志。阅读时先理解左侧问题为什么必须解决，再看右侧概念；完整的当前定义在对应章节内，避免在这里另写一套 Spec。

| 起点 / 思考中的关键矛盾 | 由此推导出的认知 | 最终落点与溯源 |
|---|---|---|
| **跨团队失配。** 依赖社区版共享服务的企业版可能没有及时获得变更信息；实际遗漏甚至会影响存量数据。 | 系统需要在新信息出现时主动发现值得追问的关联，而不是等人发现 Bug 后来提问。两个独立产品不天然需要相同规则，必须考虑依赖、业务范围和产品意图。 | Trigger、依赖产品场景（§1.1、§8.1–2、§9） |
| **静态 PR Review 并不独特。** PR 比较可由已有工具实现；代码相似或不同也不能判断有意与无意。隐性 context 很复杂，负责人也未必能完整表述或记住。 | 真正积累的资产应该是每次观察、解释、推断形成的组织认知。系统的价值要随使用而沉淀，并能主动追问产品方向，不只是提醒代码差异。 | Belief Space、持续学习、Investigator（§1.3–4、§2、§3） |
| **怎样形成最小单元？** 文档、spec 或单一事实陈述粒度不一致；给每种业务概念建立专有 schema 会限制泛化。 | 将 Belief 定义成一条可独立变化的 scoped claim，以 subject / aspect / claim / scope 四个自然语言维度表达。观察、声明和推断共用一个模型，kind 有限且由开发者控制。 | Belief、四维语义、Observed / Asserted / Inferred（§2.1–3） |
| **认知也会推导认知。** 推断（如“可能缺少某项同步”）不必发明单独的 Insight 原子。仅靠关联相似度又不能证明真实冲突。 | 推断也是 Belief；组合通过可核验的 exact premises 与 source basis 表达，检索/cluster 只负责找候选，推断要复核 scope 和替代解释。 | Basis、Belief → Belief、Cluster（§2.4、§3、§9.3） |
| **证据不能在抽取中丢失。** 文本摘要可能失真，PR 链接会变化，图片/PDF/binary 不必被转成文字。 | Source 不是新的认知原子，而是保持原件的证据载体。稳定引用与 exact revision 让每个判断可回溯；原始资源独立存于可替换的 SourceStore。 | Source、SourceStore、Trace（§2.4–6、§10） |
| **认知与现实没有客观裁判。** Kubernetes 的 reconcile 类比启发持续循环，但主观产品意图不能被算法自动归并到所谓正确状态。 | Observed World 与 Believed World 独立变化；Compare 的任务是发现差距，不是消灭差距。人可以解释任一方向，原有观测不会被人类意图覆盖。 | Dual Loop、Human Feedback（§4、§9.4、§9.7） |
| **反馈不是点赞按钮。** 如果只保存“已确认例外”或抽象教训，系统下一次仍答不出具体产品行为。 | 人的反馈作为新 Signal / Source 形成具体、带范围的认知，再被实际未来判断使用；置信度反映依据强度，不是重要性或绝对真伪。 | Human Provider、Revision、confidence、复用实验（§2.4、§4.3、§8.3、§9.5、§9.7） |
| **谁维护同一个资产？** 新 Source 的解释与从已有认知发现关系是两种不同任务，不能强迫共享同一 Agent 实现。 | Provider（Listener / Collector / Interpreter）形成认知；Investigator 做局部发现；Dream 异步维护活跃认知。三个职责可以独立替换，任何写入必须经 Lifecycle Manager。 | 角色分工、Belief Mutation Protocol（§5、§6） |
| **持续输入的成本。** 每条 PR 都进行 Agent 级语义预处理、全局去重和重要性评估，容易吞吐不足且过度筛选。 | 低门槛形成带来源的原子 Belief，接受低支持认知；通过 batching、异步 Dream、有限的候选集合逐步整理。保留具体独立主张，退役而非无条件删除。 | Provider、Trigger、Dream、历史 recall（§5.1、§6.2、§8.1、§8.4） |
| **图、向量、Memory 框架各有所长。** 将认知资产绑定某个 framework 会破坏替换性；统一查询结果也不该抹掉原生工具能力。 | Belief Space 只维护 canonical cognition；派生 Memory Projections 提供各自能力，Cognitive Interface 统一 exact refs、freshness 与工具契约。 | Projections、Cognitive Interface（§2.6、§7） |
| **持续运行与并行的边界。** 多 Provider / Investigator / Dream 同时工作，投影更新速度不一致；每次内部写入再触发自己会形成循环。 | 外部事件按时间或数量合批，调查从 changed seeds 划定范围；mutation 原子化、有版本保护和可追踪事件；projection 增量 checkpoint；内部任务有明确 cause 和预算。 | Mutation、Projection Sync、Trigger 协议（§5.2、§7.2、§8.1–2） |
| **不是什么都要打扰人，也不必再造一套工单。** 未验证的发现也可能有价值；用户无法信任不可追溯的 AI 判断与“学习完成”。早期设计给每个问题一套工单状态，但发现只反映调查当时的依据，关闭工单也不会让系统学到东西。 | Review 是一次调查的时点性产出，以不可改写的 Alert 呈现：都进入可搜索的信息流，少数主动通知，并都能追踪到 Belief revisions 和原始 Sources。人在独立的 Conversation 中提问、讨论和补充，明确确认后才提交反馈。 | Review、Alert、Conversation、Judgment Trace、工作台（§8.3、§10） |
| **POC 必须证明持续学习，而非技术堆叠。** 一次 PR 检测、一个漂亮的知识图谱或预设结论并不能证明核心价值。 | 最小纵向闭环；用未见过的 held-out 事件验证新 revision 被实际复用；通过多场景、溯源、可替换与有界运行的验收证明机制，具体框架仍待工程验证。 | POC 验收 C1–C16、实现边界（§9.5–7、§11、§12） |

这条推导链解释了为什么我们最终围绕 Belief Space 而不是 PR、图数据库或一个 Agent 设计整个产品。它不是一组永久不变的技术方案：如果新的实验证据推翻某个实现假设，应回到它试图解决的问题，提出更合适的方案，并记录依据。

仓库演进中的参考节点：[PR #5](https://github.com/GareArc/beliefloop/pull/5) 将 POC 架构、运行协议和 Review 闭环收敛为 v0.4；[PR #7](https://github.com/GareArc/beliefloop/pull/7) 将可视化改为以 Belief Space 为中心，反馈与外部 Signal 同源进入 Providers；[PR #54](https://github.com/GareArc/beliefloop/pull/54) 的最终审查以时点性的 Alert 和独立的 Conversation 取代 Review 工单流程。它们是已保存的决策节点，而不是完整原始讨论记录。

### 1.3 产品定义与价值

**BeliefLoop 是一个主动运转、持续学习、可溯源的组织认知系统。** 它从获授权的数字资产中形成组织认知，主动发现现实、产品意图及已有理解之间值得追问的关系和差异，并把人的反馈积累成能在未来复用的认知。

核心资产是组织的 Beliefs 及其历史与依据，而不是某次 PR 分析、输入文档本身、某个记忆框架或一个图谱。产品价值来自资产的持续演进和实际复用。

目标用户：维护互相依赖系统与产品的工程师、技术负责人、产品负责人，以及需要持续保持团队上下文的组织。用户不需要先建完整的业务本体或手写所有规则，不需要理解内部算法即可使用；能够查看判断依据、确认或纠正系统的理解。

价值假设：提前定位潜在失配；减少反复跨组确认；积累已知例外与设计原因；识别可能的产品意图变化；降低人工核验 AI 判断的成本。Hackfest POC 以可运行验证为目标，不承诺生产准确率、固定节省时间或商业 ROI。

### 1.4 我们如何判断产品有没有做对？

给定一次真实的新输入，系统能否：
1. 形成可追踪的新观察或认知；
2. 主动使用之前的认知，发现一个有理由的关系、风险或疑问；
3. 让人能看到该判断使用了什么、还缺什么信息；
4. 接受解释或补充，把合理变化写入可演进资产；
5. 在下一次未见过的输入中，真的使用这些新认知，给出更有依据的判断？

这五步缺少任何一项，POC 都不能完成核心证明。尤其只展示第 2 步，以及不能验证第 5 步，都不足以证明持续学习的价值。

---

## 2. 核心 Mental Model：Belief 与 Belief Space

### 2.1 Belief 的定义

> Belief 是系统关于一个对象、一个维度，在明确适用范围内持有或提出的一条可以被独立支持、核验、反驳、修订和组合的认知。

它是整个产品唯一的领域认知原子（cognitive building block）。概念上类似可组合的积木：可来自外部证据，也可来自已有认知之间的推断；可成为其他认知的前提；可随新证据或反馈演进。它不是客观事实或永久规范。

原子化原则：一条 Belief 应该能够独立变化。如果多个陈述可以被独立反驳，可以拆开；如果多个条件共同限定同一个主张，则保留在该主张的范围里。不应机械地将每一行代码、每个文档段落或每个术语都提炼成 Belief。

### 2.2 四个开放语义维度

| 字段 | 定义 | 作用 |
|---|---|---|
| subject | 认知对象是谁或是什么 | 聚合同一对象，以及不同产品或仓库中的相关对象 |
| aspect | 对象的哪个维度 | 找到语义相关的机制、接口、行为、意图 |
| claim | 一条可独立核验或修订的主张 | 表达系统持有的具体认知 |
| scope | 主张适用的条件、版本、时间、环境或边界 | 防止跨范围错误关联、误把例外当冲突、混淆历史与当前 |

四个维度均为自然语言，适用于不同产品、仓库及领域，不要求固定对象类型、不需要事先建设业务 taxonomy。scope 可以包含多种自然语言条件，不必为每种条件单独增加字段。未知范围应明确标出，不能被省略成无条件结论。

示例：

```json
{
  "subject": "Account 创建",
  "aspect": "初始化契约",
  "claim": "依赖共享账号服务的同步创建路径应遵循同一字段契约",
  "scope": "当前 CE 与使用同一服务的 EE 同步创建路径；其他入口待确认"
}
```

四维是为了让系统能够通过检索、图关系、聚类等形成有效关联，同时保持 AI 的表达自由度。结构并不要求为 Account、API、兼容性等不同领域另写数据模型。

### 2.3 形成方式：同一种模型，有限而可扩展的来源类型

最终同一种 Belief 结构既能表达直接观察，也能表达外部声明和系统自己的推断。其形成方式需要可区分，便于正确使用和展示依据。

| kind | 语义 | 示例 |
|---|---|---|
| Observed | 从已核查来源直接得到、范围明确的观察 | 在已检查的 CE 创建片段中看到 A/B/C |
| Asserted | 设计文档、人类或其他可信来源提出的声明、契约、意图或解释 | 共享创建路径应满足相同账号契约 |
| Inferred | 由已有 Beliefs / 来源推导的候选理解、关系或假设 | EE 相关创建路径可能需要同步 C |

kind 是系统预先定义、由开发者有控制地扩展的轻量枚举。Agent 从已有值选择，不自由发明新类型。它不是业务本体、事实/假设的真假判据，也与生命周期状态独立。比如同一条 Inferred 可以 Open 或经过核验后 Held；一条 Asserted 未必准确。同一 identity 的 kind 固定；人的确认形成独立的具体 Asserted Belief，而非将原有 Inferred 或 Observed 改成另一种认知。

**Insight、风险、差异、例外、契约和产品意图都不是新的原子类型或子类。** 如果它们表达可独立验证和复用的认知，就用相同的四维模型、kind 和依据表达。生成的追问或提示是输出交互，引用上述 Belief，而不是复制一个新的知识模型。

### 2.4 可演进、可信管理信息

四维描述认知的语义；必要的管理元数据使它可被追溯和学习。以下是逻辑合同示意，不是数据库结构或已实现的 API。已确认的具体认知数据契约与验收见 [architecture.md](architecture.md#cognitive-data-contract)；可执行 Schema 落地后以对应契约为工程定义。

```json
{
  "id": "B-014",
  "revision": 2,
  "kind": "asserted",
  "state": "held",
  "subject": "Account 创建",
  "aspect": "初始化契约",
  "claim": "依赖共享账号服务的创建路径应遵循同一字段契约",
  "scope": "当前 CE 与依赖该服务的 EE 同步创建路径；例外尚未获知",
  "confidence": "medium",
  "basis": {
    "source_refs": [{"source_id": "E-010"}],
    "premise_refs": [{"belief_id": "B-009", "revision": 1}],
    "reason": "相关设计声明与服务依赖认知支持；范围仍可被核验"
  },
  "recorded_at": "<timestamp>"
}
```

- id 表示认知的稳定身份；revision 表示某次不可静默覆盖的版本。分析记录中的引用应固定到确切版本，不随当前版本自动变化。
- state 只需要 Open、Held、Retired。它表达系统使用认知的方式，不表示客观的真假。
- basis 保存实际使用的原始来源、其他 Belief 的指定版本和简洁的可核验依据。引用必须存在，不能引用凭空生成的来源；推断的前提可递归追溯。
- confidence 是系统根据证据/反馈支持程度与未解决不确定性给出的参考级别。POC 可用 Low / Medium / High，或同等简洁表示。不需要假装经过概率校准。
- 支持次数、来源独立性、证据质量、重复的实际核验以及人的解释都可影响 confidence；相同来源重复出现不构成独立证明。新证据可以降低可信度。未核验的假设保持明确的低支持或待验证状态。
- 可信度和重要性不是一个概念。高可信且相关的核心认知可以被优先检索或作为判断前提，但低可信的潜在冲突不能因分数低而永久被忽略。以相关性、scope、当前性、影响、可信程度共同筛选；POC 不要求另造一套打分公式或永久的重要性字段。

### 2.5 Source：证据的原始载体

Source 不是第二个认知原子，而是支撑认知的不可变原始资源。URL 可以是定位信息，但不是稳定证据（网页、PR、文件会改变或消失）。Provider 收集获授权的原始内容：包括 diff、文本、截图、PDF、二进制等；保留字节、媒体类型、来源定位、捕获时间、版本/覆盖范围和内容 hash。用稳定 Source ID（如 E-021）引用，不将 bucket 路径绑定进 Belief。每个 Source ID 是一个不可变采集快照，同一上游资源的变更可以形成新快照；字节去重不能抹除独立来源。Reference 只是带可选定位信息的值对象，不是新的持久化领域实体。SourceStore 保持可替换；POC 使用同一事务支持的数据库 bytes/metadata 存储，不强制 OCR/文本化。未来对象存储适配需保持原子准入保证，不能假设 SQL 能回滚外部对象。引用外部链接可作补充；没有快照的内容不得声称可完整核验。POC 只接入可供整个团队共同使用的获授权材料，所有已准入来源可在同一个 Belief Space 中读取。Provider 先在内存准备原件和 drafts，再由 Lifecycle 原子提交 Source、Belief 与 Commit Log；失败不留部分数据。不持有事务等待 AI。具体契约见 [Architecture — Provider Contract](architecture.md#provider-contract)。

### 2.6 Belief Space 是什么？

唯一 canonical cognition：Belief identity、immutable revisions、当前版本与 basis 引用。SourceStore 负责原始字节的独立逻辑所有权；新 Source 与其认知原子准入，两者通过稳定引用相连。网络关系可从共享语义、basis 与可替换投影产生，无需预先发明领域关系枚举。它不是客观真理库，不是某个特定图数据库，也不是整个运行时状态的容器。

---

## 3. 从单元到网络：组合、关联与推断

### 3.1 Belief → Belief

原始来源产生认知，已有认知也可以产生新的认知。最重要的组合行为就是将若干真实的、带范围的前提变成一条新的候选认知。

```text
E-021 → B-021@1：CE 已检查片段中观察到 A/B/C
E-022 → B-022@1：EE 已检查片段中观察到 A/B
E-010 → B-014@2：共享契约可能适用

B-021@1 ─┐
B-022@1 ─┼─→ B-039@1：可能存在 C 初始化遗漏（Inferred · Open）
B-014@2 ─┘
```

B-039 与其他 Belief 同结构。它未来可以被确认、修订、退役，或带着明确的不确定性被其他推断引用。系统不需要创建专门的 Gap、Issue 或 Insight 知识实体。

依据引用是必要的关系结构。通过普通的 premise refs、source refs 和可核验的自然语言依据就能形成来源关系；必要时可以做检索/关系投影。没有必要预定义大量领域关系枚举。相关、相似或同一 cluster 只表示值得检查，不代表逻辑蕴含、真实冲突或因果关系已经成立。

### 3.2 如何匹配相关认知？

1. 使用四个语义维度、新来源的上下文与已有依赖认知生成检索条件。对象名称和仓库名只是线索，不是必要匹配条件。
2. 通过文本、语义 embedding、图遍历、时间索引或其他可替换的算法找出有限的候选集；Cluster 可以是临时聚拢的一组相关 Beliefs。
3. 对候选复核对象、共同机制、scope、依赖、时间/版本、实际行为与预期意图；选择确实可比较或组合的前提。
4. 对实际证据和前提提出新问题、可支持的推断、替代解释以及缺失证据。相关性不足，可以什么都不做。
5. 稳定的新认知/候选假设通过 Lifecycle 才可写入；由本次推断使用的精确引用构成可追踪依据。

Cluster 和图关系可以提升召回、关联与可视化，但本身不是新的认知资产。避免循环引用、自我强化，以及把同一来源的重复陈述视作多个独立证据。某个推断再次被作为前提时必须保留它的 kind、状态、scope 和不确定性。

### 3.3 主动发现不只是检测冲突

系统可以比较现实与已有意图，可以在已有 Beliefs 中探索新的假设，也可以提出值得了解的新问题，例如：
- 两条依赖路径的实现是否符合共享契约？
- 新功能行为可能与旧产品意图不一致，是否是有意调整？
- 多条相关认知是否共同提示一个仍缺证据的设计机会？
- 某个无法解决的推断还需要哪些来源才能核验？

用户收到的是具体、带依据且可行动的追问或发现，而不是所有可能的相似项。一个新建议如果可以表达为可修订的认知，也进入同一 Belief 模型。POC 首先证明与新信号相关的主动推断；没有新信号时更长链的自主探索属于扩展能力（有余力再做），应受时间、任务范围和调用预算约束。

**探索可以大胆，结论必须有据。** Memory Projections 应以多样、可替换的检索方式，让可能相关的关系更容易被发现；Investigator 广泛探索这些候选关系，再用现有证据核验其含义。证据还不能确立某个关系时，可以就有依据的具体疑点提问，但不能把它写成结论。一次调查不必找全所有关系：由变更触发的调查和定期调查（包括未来的抽样策略）可以在多轮中逐步发现。检索与关联发现的后续研究记录在 [roadmap #20](https://github.com/GareArc/beliefloop/issues/20)。

---

## 4. 两个认知世界与持续反馈循环

### 4.1 Dual Loop 的定位

系统不会获得完整的客观现实，也无法将组织对产品的理解视为绝对正确。它维护两个具有不同语义和变化来源的认知视图。

| 视图 | 含义 | 如何更新 |
|---|---|---|
| Observed World | 当前已检查范围内、带来源与时间的现实观察 | 新来源和核验产生 Observed Beliefs，历史证据保留 |
| Believed World | 系统当前持有的组织认知、意图、解释和明确标注的开放假设 | 新来源、推断与反馈形成、增强、修订或退役 Beliefs |

这不是两种认知数据模型，也不必对应两套数据库，更不是互斥的分类。一个已观察且支持充分的 Belief 也可以用于未来判断。两种视图区分「我们现在观察到了什么」与「我们目前怎样理解」。

### 4.2 Compare 的作用：发现差距，而非主动收敛

```text
             外部信号 / 新证据
                     │
         ┌───────────▼───────────┐
         │   Observed World ↻    │  已检查到的现实
         └───────────┬───────────┘
                     │
            持续比较相关认知  ───────────► 有价值的差距 / 问题
                     │                          │
         ┌───────────▼───────────┐              ↕
         │   Believed World ↻    │          人类解释与决策
         └───────────┬───────────┘              │
                     └──── 认知学习 / 新证据 ◄───┘
```

一个差距可以代表实际遗漏、已知例外、新产品意图、过时理解、时间/范围不同，或者仅仅证据不足。系统要呈现可具体说明的差距及其依据，不预先假定哪边应改变。

重合度、对齐程度、局部差异或未知可以作为可视化参考指标，不以最大化重合度或消除所有差距为目标。POC 应优先用定性且有证据的局部状态；不需要伪精确的全局分数。

人提供反馈后，有时应保留认知并由人处理现实问题，有时应改变认知，有时需要更多证据。仅仅修改 Belief 不意味着代码、文档、现实状态已改变。只有新证据可以更新相关的观察视图。

### 4.3 反馈不是简单的奖励标记

反馈可以确认 AI 找到的问题，可以解释为什么是合理差异，也可以补充 AI 漏掉的信息；可以提示产品意图改变或说明某项工作应当暂缓。关键是保留解释、对象、范围、出处和时间，再将它们转化为今后可以复用的认知。

反馈学习在 POC 中指持久化外部认知和更新检索上下文，不是训练模型参数或承诺强化学习算法。用户确认的例外可以减少以后同范围的无意义提醒；它绝不能变为全局忽略规则。模型只是可能越来越有依据，不保证随反馈次数单调提高准确率。

---

## 5. Belief Lifecycle：认知自身如何演进

### 5.1 State 与 mutation 分开

Open（候选或争议）、Held（当前采用但可修订）、Retired（退出当前认知）。confidence 表示支持强度而非事实概率或重要程度；Open 仍可作为明确不确定的前提。不能用高 confidence 自动覆盖人的明确产品意图。

原子写入仅三种：**Create**（新 identity）、**Revise**（同一原子 claim 的新版本）、**Retire**（新版本标为退出使用）。旧修订不可改写。Observed 和 Asserted 表达某一时点的观察或声明，其四维语义、kind、依据不得原地修订；新观察或新声明通过 Provider Create 新 identity，Dream 在有明确替代依据时 Retire 旧 identity，保留其历史与出处。等价的 Observed/Asserted 可以共存，POC 不做语义合并。只有 Inferred 可以由 Dream Revise 或合并（Revise survivor + Retire duplicates，或确有独立新推断时 Create）。Keep 无写入，不同 scope 不因相似而合并。

Retired 默认不进入活跃检索；显式历史检索与 exact revision 查看仍可用。新证据可支持重新形成认知，或对 Inferred 经核验 Revise 重新启用，不能因相似命中自动复活。POC 不做硬删除；未来可自定义保留期（如 180 天），后台 GC 仅在没有受保护的 Trace、历史/依据引用与审计要求时清理，不能破坏递归溯源；Source 独立保留策略。退役减少活跃工作集，不承诺历史存储恒定。

### 5.2 Belief Mutation Protocol

所有 Provider、Investigator、Dream 都提交同一种 Mutation Batch；只有 Lifecycle Manager 提交 canonical 写入；Provider 仅 Create Observed/Asserted，Investigator 仅 Create Inferred，Dream 统一维护已有认知并可 Create Inferred。角色能力由可信组装与 Lifecycle 验证，不引入用户访问控制系统。修订不可改写；预期版本保护、原子提交、幂等重试、持久有序变更保障并行认知活动安全。修改目标的版本冲突由角色策略处理，Dream 跳过至后续维护，不自动覆盖或强制重推断；新推断的依据可引用精确历史 revision，不因依据更新强制重算。Lifecycle Manager 不做语义去重、推理或真伪裁决。具体输入、输出、事务与错误协议的唯一工程定义见 [Architecture — Mutation Contract](architecture.md#mutation-contract)。

---

## 6. 系统架构：一个内核，独立角色

![BeliefLoop 的数据、角色与反馈路径](../assets/brand/architecture.svg)

### 6.1 模块职责与资产边界

```text
Provider [own Trigger/Listener → Collector → Interpreter]
                   prepared Source + drafts → Lifecycle Manager ──→ Belief Space
                                               └─ SourceStore (atomic admission)
                                            ↑                      │
                               Mutation Batch               ordered changes
                                 ↑          ↑                      ↓
                              Dream    Investigator ← Cognitive Interface ← Projections
                                           │           ↖ exact canonical read
                                   Judgment (Trace) → Review
                                           ↓
                             Alert feed (+ selective notification)
                                           ⇣ may be referenced
              Conversation → explicit confirmation → Human Provider → same write path
```

SourceStore 保存原始资源；Belief Space 保存原子和修订。Projection 只保存派生读模型；Cognitive Interface 提供统一读能力。Investigator 探索认知和现实的差距，Dream 优化记忆本身。Runtime 负责内部认知触发、缓冲和调度；Runner 管理单次实际执行。各 Provider 自己拥有外部触发，可直接执行或复用 Runtime。模块通过显式依赖组装，按本领域接口直接调用；详见 [Architecture](architecture.md)。

### 6.2 Provider 与 Interpreter

Provider 是外部信号到候选 Belief 的完整可替换单位，内部可以拆为 Listener（订阅/回放/初始化事件）、Collector（决定获取哪些版本、片段、文件、原始资源及覆盖范围）、Interpreter（将实际所见形成四维原子）。结构化解析、模板、便宜模型、batch LLM 或 Agent 均可选；**准入只要求可核验的原子、正确 kind/scope、真实 basis、合规 shape**。允许 low-confidence Open 进入；不要为每个 PR 强制 Agent、clustering、跨仓库搜索、重要性判断或语义去重。抽取可能失真，原始证据必须与 drafts 原子提交；无法可靠抽取则记录失败、不留下孤立 Source、不编造 Belief。Provider 拥有提炼 Harness，使用共享 Model Gateway 的基础能力；只 Create Observed/Asserted，不搜索或维护 Space。Repo 初始化是显式 Trigger，Collector 可在获授权范围内有限探索；和 PR 事件共用管线。POC 硬编码一个 PR/diff 或文档 Provider 和反馈 Provider。

### 6.3 Investigator 与 Dream

Investigator 围绕各自独立的 Seed，使用 Cognitive Interface 查询/扩展/核验整个 Belief Space 中的局部认知，比较 scope、现实与意图，产出新的 Inferred Belief、Review 内容与实际 Trace。每个 Seed 可进行多次有界查询；允许主动提出新问题，不全空间扫描。Investigator 不 Revise 或 Retire 已有 Belief。Dream 是唯一负责已有认知维护的角色（§8.4），不承担面向业务的主动侦查。二者独立、共享读写协议、可并行多个 worker；各自不直接改存储或彼此调用。

**没有新变更时，谁会回看旧问题？** 可选的 [Skeptic](architecture.md#optional-skeptic-policy) 与 Investigator 同属 M4，默认关闭。它独立抽样已有的活跃观察与声明，检查范围、时间和例外。以 §9 为例，即使今天没有新 PR，它也可能读到共享契约 B-014@2 和 EE 创建片段 B-022@1，提出一条只进入信息流的 Alert：「EE 是否由另一个初始化器补齐字段？」片段本身不足以证明遗漏。如果已有解释能消除疑问，就不提问。

Skeptic 的每项输出都要引用实际读过的至少两条不同的 Observed 或 Asserted Belief。它的提问只进入信息流，不能主动通知。若提出新的 Open Inferred Belief，同一判断里必须有直接指向它的提问。它不能修改或退役已有认知。可选的 [Distiller](architecture.md#distiller) 只读提炼带引用的 Brief，供人查看。两者都不影响核心反馈流程独立运行。

### 6.4 角色契约的工程边界

具体公共读写、服务调用与运行边界以 [Architecture](architecture.md) 为准。模块不关心其他模块内部算法；统一的是共享认知读写语义，不是工具实现。Investigator 和可选的 Skeptic 记录 Judgment 后结束。Runtime 负责把其中的认知变更提交给 Lifecycle Manager，再交由 Review Desk 发布问题。Dream 的维护操作直接通过 Lifecycle Manager 提交。

---

## 7. Memory Projections 与统一认知读取

### 7.1 为什么要做投影层？

同一组 Beliefs 可以投影为向量、图、时间索引或 agent memory；不同算法的关联结果有不同价值。Projection 不是独立记忆真相，不能反写 canonical。原生结果必须映射实际 Belief refs；聚类、相似性、路径等仅是检索提示，不代表推理已完成。POC 一个简单检索即可，不要求全框架适配；另一个极简投影可测试同步速度差。

### 7.2 Projection Sync Protocol

Lifecycle 事务提交后发有序 durable change events，独立 Projection 从其持久 checkpoint 增量消费，幂等 apply（按 commit 序号/修订）；成功才推进连续 checkpoint，失败重试，不能跳过未完成的 commit。可使用单数据库 outbox，不需消息中间件。删除投影只删除派生索引。重建读取一致的 canonical snapshot watermark W，从 W 后回放，再切换可用索引。各 projection 可不同速度。

Work Unit 带 seed commit 的 minWatermark。Runtime 对配置的 Projection 等待一次可配置的最长时长，到达目标即可提前开始；超时便使用当时可用的 Projection 状态继续调查，无需追求全局最新，也不另做 canonical fallback scan 或因滞后重复延后任务。不可用的投影如实标注不可用；不能解释为没有相关 Belief。接口和 Trace 记录实际 checkpoint、coverage 与采用的精确 revision；不承诺全局一致快照，索引没找到不代表不存在。

### 7.3 Cognitive Interface（统一认知读取）

基础查询、准确 revision 检视、Source 读取及投影原生能力由 [Architecture — Cognitive Read Contract](architecture.md#cognitive-read-contract) 定义。Agent 只看到统一 search 与 canonical get，默认检索集合由配置决定并合并候选；能力名称和解释由开发者提供，Graph、Vector 等保留额外原生工具，不必假装提供相同算法。统一的是可检查引用与 freshness envelope。原生 score、path、cluster 不是事实；候选不等于实际使用前提。上层选择工具、核验所见、记录实际结果和采纳引用；推断输出走 Mutation。

### 7.4 通用推理机制位于上层

语义冲突、意图、解释与范围判断需要上层推断，不是某个 graph 或 embedding 算法的职责。算法做候选检索、排序、提示；Agent 选择工具并验证、形成原子结论。控制探索轮数、候选数量、成本预算；证据不足时输出未知或问人，不做无尽的自由循环。

---

## 8. 运行协议：信号、调查、整理、反馈

### 8.1 Trigger Protocol：有界批处理

外部事件由各 Provider 自己监听和解释，可以复用可靠缓冲/调度；Runtime 不维护外部事件到 Provider 的映射。已提交的外部变更形成调查 seed，达到时间窗 OR 数量触发调查。所有内部写入同步投影，但不因 Investigator/Dream 的内部输出自动递归触发调查或维护。反馈作为新授权信号可引用相关 Alert；Dream 周期地处理有界维护候选。具体调度、恢复、触发策略、Runner 与资源生命周期遵从 [Architecture — Runtime and Runner](architecture.md#runtime-and-runner)。POC 单进程起步，不要求集群或 swarm。

### 8.2 Investigator：从 delta 划定搜索

1. Seed = 本批实际 changed revision，或显式反馈/人工调查的 target。每个 Seed 是独立调查起点；Batch 只做执行优化，按可配置数量切分 Work Unit（POC 默认 10 个 Seed），无需按 Source、语义或权限聚类。Work Unit 只是运行时输入值对象，不独立持久化为领域实体。
2. 按 §7.2 有界等待 Projection；在完整 Belief Space 中用四维及来源 scope 做 Top-K 检索，按需要沿 premise/关联扩展几次，补查产品依赖、意图、例外、时间和实际覆盖。
3. Inspect exact revision 与 source；必要时查独立证据；相关性不等于冲突，没观察不等于不存在。区分当前事实、提案、意图、已知例外与未知。
4. 考虑同/异 scope、潜在影响与证据强度。Judgment 逐 Seed 记录 Covered（可无发现）或 Unresolved（明确原因），并在对应 Result 中直接保存推断与 Review 输出及各自的实际证据绑定。Runtime 在持久化 Judgment 前校验输入 Seed 与 Result 一一对应；Judgment 从 Result 派生 Seed 集合，不另存 Work Unit、Seeds、minWatermark 或顶层 Outputs。
5. 有实质值得复核才产出 Review，并决定只进入信息流还是主动通知；若无需写入新认知，Runtime 可直接交给 Review Desk 发布。写入被拒绝时不发布。若提交成功后发布中断，Runtime 可从已记录的 Judgment 按同一操作 ID 恢复，无需重新推理。POC 暂不做跨调查的复杂语义去重或聚合。每个 task 有界执行，预算耗尽时保留有效结果和显式 Unresolved。

不同 worker 读取公共 Cognition，通过 optimistic mutation 和幂等结果协调；无需共享 Agent 会话。推理无状态、认知持久化。无外部新输入时有界内部任务结束；不对认知真伪或数学收敛作保证。无法决定优先级时宁可只进入信息流。

### 8.3 Alert、Conversation 与反馈确认

**一次调查的三个说法。** Judgment 是调查记录；Review 是其中值得人注意的产出；Alert 是人看到的 Review。它们不需要三种持久化实体。Review 只反映调查当时可用的证据与认知，不保证送达或阅读时情况依旧；外界后来的变化也不会让一条当时有依据的 Review 失效。系统的责任是在调查时正确使用已有证据。

**为什么没有工单。** 让每个问题经历回复、解决、驳回等状态，会把产品变成又一个待办系统，还要持续维护旧问题是否仍然成立；而关闭一张工单既不改变认知，也不证明系统学到了什么。因此 Alert 是不可改写的历史发现：不能回复、编辑、解决、驳回或重开，也没有稳定等待期、自动撤回或持续的有效性扫描。情况变化由之后的调查重新判断。

**一份 Alert，两种曝光。** 有依据且值得复核的发现（潜在产品影响、未验证关系、意图变更、缺失上下文）都进入信息流，可按 subject、scope、曝光方式和 owner 搜索、过滤；只在潜在影响、时效、依据、需要人类判断的价值均足以支撑打扰时，才同时主动通知可能负责或知情的人（POC 固定 owner 映射，界面内通知即可）。证据强弱与风险重要性独立；低置信但影响大可以询问，低价值或无依据的发现不应打扰人。POC 由 Investigator 决定曝光方式并给出简短理由，M6 保证同一次发布重试幂等；不同调查可能提出相近的问题，语义去重、聚合及复杂评分根据实际需要再设计。无论是否通知，每条 Alert 都展示调查时间、问题、理由和 exact Belief revision，并可追溯到 Trace 与原始 Source。已读/未读只是个人的展示状态，不表示问题已经处理。

**独立的 Conversation。** 人不必等到 Alert 才能与系统对话。人可以只读地询问已有认知（Ask，回答带引用），补充背景、纠正误解，或在没有 Alert 时直接教给系统（Teach）。一次 Conversation 可以引用多条 Alert 和 Belief，一条 Alert 也可以被多次 Conversation 引用，二者没有从属关系。Conversation 负责交互与编排，通过公开接口使用已有的检索与溯源能力，不直接创建、修订、退役或合并 Belief。Agent 可以阅读 Alert 并参与对话，发言保留其身份；只有人能确认反馈。

**明确确认后才形成认知。** 普通对话和只读提问不产生新认知，讨论可以持续多轮。人明确确认后，系统把完整、不可变、逐条署名的对话记录作为一次反馈提交，其中包括原问题和引用的相关上下文。Human Provider 将它保存为新 Source，提取**具体、独立、带范围的 Asserted Beliefs**，并走同一 Lifecycle。只有确认者最后一条发言所陈述或确认的主张才成为 Asserted；此前的讨论和 Agent 的说法只是上下文。回答未知仍为未知，不形成认知。提交失败必须可见、可重试，重试不会重复写入。

提交反馈不改动被引用的 Alert、旧推断或过去的 Observed：人确认产品意图≠新实现证据，旧推断仍由 Dream 维护。新声明作为普通外部变更触发后续调查，重新审视相关认知。Alert 已读、对话结束或提交成功都不能单独证明学习；下一次实际调查必须可检索并采用具体反馈形成的认知，不能只存泛化教训。

### 8.4 Dream：异步认知 consolidation

Dream 是可替换的维护角色，类似后台 memory consolidation，但这里维护的是可核查的组织认知而非会话摘要。Dream 内部设 Deduplicator（查重）、Curator（有效性维护）、Synthesizer（产生有价值的抽象），各有独立 Harness，可并行也可替换为确定性算法。按有限的 Commit Log 增量 seed、相关邻域与投影候选执行，不扫描全量。维护是 best-effort，允许暂时重复、过时或漏处理；不强制每条认知精确消费。默认调度与简单 cursor 的唯一工程定义见 [Architecture — Dream](architecture.md#dream-best-effort)。先 cheap 候选（完全重复、近邻、时间/状态），语义合并再用模型或其他实现。只对 claim + scope 等价的 Inferred 做语义合并，保留全部依据、退役冗余；Observed 和 Asserted 的语义及原始依据不可 Revise，重复项暂可共存；缺证据、争议或不同范围不等于冗余。只有可独立验证且确有新价值的抽象才 Create 新 Belief，其具体事实仍保留；单纯摘要/聚类留在投影，避免压缩掉独立产品认知。新来源通过 Provider 创建替代事实或声明，Dream 在过时/被明确替代时 Retire 旧事实或声明。保护人的明确声明；不靠年龄、置信度或访问频率单独删除。保留历史/出处与 retire 原因，历史显式 recall；POC 不做硬删除，资源与活跃量指标用于评估而不是承诺数据收敛。Dream 的修改也走同一 mutation/trace/同步，人工可审计；不把冲突强行消除。

---

## 9. 完整示例：依赖产品的隐性契约

案例中的具体字段、文本和 ID 为可公开的简化样例，用于验证机制；不要求后端写死 Dify 或 Account 的专用规则。说明中 A/B/C 对应 id/email/new_field。

### 9.1 已有认知（可由旧文档解释得到）

E-010 是一份获授权的示例契约声明：依赖共享账号服务的创建入口应满足同一账号初始化契约。另有相关依赖认知 B-009。

```text
B-014@2  Asserted · Held
subject: Account 创建
aspect: 初始化契约
claim: 依赖共享账号服务的创建路径应遵循同一字段契约
scope: 当前涉及的 CE 与 EE 共享服务路径；例外尚未获知
basis: E-010、B-009 的有效版本
confidence: medium
```

这是一个可被质疑的组织认知，不是证明所有入口都必须一致的不可更改规则。POC 可以有声明清楚的 seeded 初始认知及其来源，但不得预先写入新事件的预期冲突结论。

### 9.2 一个新 PR 来了：Interpreter 形成观察

E-021：CE c1 的相关 PR diff，出现账号创建中设置 id、email、new_field 的片段；
E-022：EE e1 已检查的对应创建代码，只观察到 id、email。

| ID | kind | subject / aspect | claim | scope |
|---|---|---|---|---|
| B-021@1 | Observed | CE Account.create / 创建字段 | 已检查创建片段显式设置 id、email、new_field | CE c1 PR; 仅已检查片段 |
| B-022@1 | Observed | EE Account.create / 创建字段 | 已检查创建片段显式设置 id、email | EE e1 对应路径；其他初始化路径未知 |

两条观察各自有独立原始来源引用。在所检查片段中没有观察到字段 C，并不等于 EE 没有设置 C。可能由另一个初始化器负责，可能在不同版本或不同的部署时间，可能是规则本来就不适用。

### 9.3 Investigator：找到相关认知并提出推断

基于对象/维度/适用范围，检索实际相关的 B-022、B-014@2 以及可能存在的其他初始化职责或例外认知。检查两边共享服务与具体创建路径的依赖，不根据代码相似直接判定交付 Bug。

当已有共享契约可能适用、所检查片段字段集合不同，同时没有足够证据排除替代解释时，形成一条独立的候选推断：

```json
{
  "belief_id": "B-039",
  "revision": 1,
  "kind": "inferred",
  "state": "open",
  "subject": "EE Account 创建",
  "aspect": "共享字段契约一致性",
  "claim": "EE 的相关创建路径可能存在 new_field 同步遗漏",
  "scope": "CE c1 变更、EE e1 已检查路径；其他初始化机制尚未核验",
  "confidence": "low",
  "basis": {
    "source_refs": ["E-021", "E-022", "E-010"],
    "premise_refs": ["B-021@1", "B-022@1", "B-014@2"],
    "reason": "所检查片段字段集合不同，相关共享契约可能适用；另有初始化机制或产品例外均可解释差异。"
  }
}
```

以 Alert 向可能知情的人呈现追问：**EE 此路径的 new_field 是否由其他机制初始化，还是应该同步此次共享契约变化？**

这条提示带着 B-039 和实际分析 Trace。它不是已确认遗漏的 Bug 报告。人能够直接打开两个实际代码片段、旧契约和候选推断的依据。

### 9.4 三类反馈，三种可能演进

| 人类反馈（独立的示意分支） | Believed World 可能如何演进 | Observed World 如何演进 |
|---|---|---|
| 确实是遗漏；两个同步共享入口应一致 | 反馈形成新的具体 Asserted Belief；B-039 可由 Dream 修订或退役 | 在获得新修复证据之前仍保留原观察 |
| 有意例外：独立导入入口的字段由后续初始化器负责 | 反馈形成新 Asserted Belief，限定同步共享创建路径并说明独立异步导入例外；旧 B-014 的历史保留，有明确替代依据时 Dream 退役旧项，相关 B-039 由 Dream 维护 | A/B 片段的观察不变，人的解释作为来源，实际初始化仍可核验 |
| 真实产品方向改变：该范围不再需要遵循旧字段契约 | Provider 创建新声明，Dream 有明确替代依据时退役旧声明；历史仍可查 | 后续实现需要真实新证据；不预设团队已经完成变更 |

其他反馈可以是「我不知道」「你漏看另一个文件」「这项规则并不适用这个版本」。应表现为仍然未知或新来源，而不是必须选择三个示意按钮之一。

### 9.5 核心实验证明学习而不是伪造

以一组 Counterfactual Evaluation 作为 POC 的核心学习实验。采用 §9.7 的发布默认值场景，准备一条未用于学习的新 EE 发布入口变更，即 §11.3 C6 的唯一对照实验组。Control、World A、World B 从相同初始认知出发，使用相同的新事件、模型、Harness 和配置；仅有反馈不同。

1. **Control**：没有本次人类反馈。记录真实候选、采纳引用、结论和未知；允许保持不确定。
2. **World A**：反馈明确 EE 应默认组织内可见。通过真实 Human Provider 形成具体 Asserted Belief，再运行相同 held-out 事件；检查判断有依据地反映该约束。
3. **World B**：反馈明确 EE 的该范围应默认公开。通过同一准入流程形成不同的 Asserted Belief，再运行同一事件；检查判断反映不同的产品意图，并保留未核验的实现细节。
4. 在三个条件下核对 Formation（反馈形成可追溯认知）、Retrieval（真正检索到该认知）、Adoption（明确采纳具体 revision）与 Decision（最终判断反映相应反馈）。检查证据和范围，记录实际失败或相同输出，不能事后改预期或伪造差异。

该实验检验系统是否能从不同反馈中学习并形成与之相符的未来判断；任何范围外例外都不得被无条件泛化。不以少量样本宣称普遍准确率或模型参数学习。更大 benchmark 留待确有需要时再做。

### 9.6 第二个场景：单产品意图变化

旧设计声明 E-101 得到 B-101（Asserted · Held）：普通用户可以自助开通账号，范围为当前版本普通用户场景。新 PR E-102 的已检查片段出现管理员审批要求（明确是否仅为 proposed diff）。

Interpreter 形成新的观察；Investigator 使用同一模型与读取接口，关联旧意图和新观察，提出 B-102（Inferred · Open）：当前审批变更可能与旧自助开通意图不一致，是否意味着产品方向已经调整？若负责人确认，由 Human Provider 形成新 Asserted Belief，Dream 在明确替代时退役旧声明，并让后续判断引用实际采纳的新认知。

这里不需要两个产品线、字段差异或新的数据类型。第二场景的价值是证明核心建模和推断机制真能泛化，而不只是把第一场景写成特别规则。

---

### 9.7 产品差异与人类反馈的完整闭环（独立虚构示例）

CE 的文档 E-110 描述应用发布默认公开；EE 文档 E-111 描述发布默认组织内可见；旧共享能力说明 E-109 只说明共享发布能力。Provider 分别形成可溯源观察/声明。Investigator 从本次变更的 seed 查到三个具体认知，提出 B-109@1（Inferred/Open）：两版默认访问策略不同，可能是有意产品范围差异，也可能是未对齐。因为涉及默认可见性，这条 Alert 会主动通知负责人；另一个影响有限的文档术语差异只进入信息流。两条 Alert 都能 trace 到原始来源。

负责人在 Conversation 中引用这条 Alert，并确认提交虚构反馈 E-112：企业版默认组织内，社区版默认公开；企业版仅允许组织管理员明确开启公开。形成三条独立 Asserted Beliefs（示意）：

| Belief | subject / aspect | claim | scope |
|---|---|---|---|
| B-110@1 | 企业版发布 / 默认访问 | 默认组织内可见 | EE 常规发布 |
| B-111@1 | 社区版发布 / 默认访问 | 默认公开 | CE 常规发布 |
| B-112@1 | 企业版发布 / 公开权限 | 仅组织管理员明确开启公开 | EE 公开选项 |

三条都引用 E-112；有必要时可额外形成推断「共享发布能力不代表共享默认访问策略」，不能替代这三条具体认知。重查 B-109@1，记录有意差异解释；若实现还未核验保持未知。下一次 EE 文档描述组织内默认、管理员可公开，不机械报冲突；若新观察是普通用户默认公开则可能重新询问。用相同机制和 held-out 对照验证，非硬编码规则。只进入信息流的 Alert 同样可以被引用并补充反馈。

---

## 10. Cognitive Observability：前端不是 AI 外壳

### 10.1 用户首先需要看到什么？

产品需要表现为一个持续活动的认知系统，而不是单次问答窗口。前端要让用户理解它为什么找自己、实际依据是什么、哪里仍然不确定、自己给出的解释改变了什么，以及后来判断是否使用了变化后的知识。

建议从一个核心工作台的活动与判断出发，围绕真实数据逐层下钻。以下是信息架构与概念，不是最终页面设计或组件 SDK。

| 概念 | 核心职责 | 实际数据依赖 |
|---|---|---|
| Activity / Signals | 展示新输入、处理状态、可核验的当前活动、待确认发现 | 来源、执行状态、输出引用及错误；明确实时/回放/示意 |
| Alert 信息流 | 可搜索的时点性发现；按曝光方式和 owner 筛选；个人已读/未读 | Review、调查时间、对应 exact Belief revision、Trace、依据和未知 |
| Conversation | 带引用的只读问答；引用 Alert 和 Belief；补充、纠正，明确确认后提交反馈，提交失败可见、可重试 | 逐条署名的对话、被引用的 exact revisions、提交的反馈原文与准入结果 |
| Judgment Trace | 从一个判断向下追溯实际输入、使用的认知前提、候选推断 | 真正的 run 记录、来源位置、固定 revision refs |
| Belief Inspector | 展示四维语义、kind/state/confidence、出处与关系、版本历史 | canonical Belief 修订版本及相关来源 |
| Evolution | 查看反馈形成了哪些认知，以及认知变化前后 | 反馈原文、引用的判断与版本、Lifecycle commit 记录 |
| Comparison / Reuse | 让人核对后续真正使用了什么新认知 | 不同 run 的相应输入、引用版本、结果和适用范围 |

主流程：

```text
Activity
  └─ Alert（信息流或主动通知）
       └─ Trace（真实输入、采纳的认知版本和候选推断）
            ├─ Source Detail（实际片段、版本与范围）
            └─ Belief Inspector（四维、状态、依据与 revision）

Conversation（可引用任意 Alert / Belief，也可独立开始）
  └─ 明确确认并提交反馈
       └─ 反馈进入 Lifecycle（认知变化前后）
            └─ Future Judgment（真实使用的新版本）
```

**长期方向：Timeline。** 产品最终会以按时间展开的事件呈现系统活动，如发现、准入、推断、人类反馈与认知维护，Alert 只是其中值得人注意的一类。视觉与交互设计、统一事件 schema、事件流基础设施和持久化都推迟到 MVP 之后，也不是 Gate 3 的依赖。

不要求一开始展示完整网络图或开发所有页面；以当前判断的局部依赖、可交互溯源与前后变化优先。主页的星云/积木、双世界、架构动画只是解释产品的概念示意；真正 POC 的结论、节点和历史需来自真实记录。

### 10.2 最小溯源合同

用户需要从一条 Review 或判断追溯真实执行、已采纳的认知、实际投影读取结果和原始 Source；跨任务和反馈的历史仍连续可查。候选不等于实际使用，历史 revision 不能替换为现行版本。只显示执行时记录的实际输入、输出、简明可检查理由及未知，不要求模型私有思维链，也不重算当前 Projection 伪装历史回放。POC 中 Trace 与 Belief Inspector 可访问同一 Space 的已准入来源；公开演示使用示意素材。详细记录与回放边界见 [Architecture — Instrumentation and Trace](architecture.md#instrumentation-and-trace)。

前端 P0 DoD：可检索只进入信息流和主动通知的 Alert，区分曝光方式与个人已读/未读；从两者均可溯源，并能在 Conversation 中引用；从实际候选推断能点开两份来源和一个旧 Belief 版本；能区分观察、声明、推断与未核验；能确认并提交真实反馈、看到旧/新版本差异；能查看下一次实际复用的新版本；处理错误、历史回放与示例都有清楚标记。

---

## 11. POC：不到 20 天，我们必须证明什么？

### 11.1 实现原则与优先级

本次内部 Hackfest 的时间预算不足 20 天；以 18 天作为规划参考，实际有效开发日、团队人数、模型调用额度与可用授权材料尚未确定。目标是 Proof of Concept，先完成纵向最小闭环，不需要先实现完整平台。

| P0：必须真实运行 | 可简化或固定配置 |
|---|---|
| 有来源的 Interpreter 提取、归一和 Belief 创建 | 固定一个 PR/diff/doc 输入格式，手工回放；源码/反馈对象存储或本地 adapter |
| 检索实际相关认知、Investigator 复核和生成候选推断 | 单一简单检索/投影，轻量 Top-K，固定几个 repo 与 owner 映射；第二个轻量测试投影模拟滞后 |
| 确定认知提议及真实 Lifecycle 版本化变更 | 小型持久化数据、简单函数接口、单进程、CAS + outbox + 有界 batch/worker |
| 人类反馈、认知演进、未来事件实际复用 | 一页对话与反馈、版本检查器；有限样例及受控对照 |
| 真实判断溯源与前端交互 | 简单 Alert 信息流 + 界面内通知、局部 Trace、可搜索/筛选；异步 Dream 合并/退役 |
| 至少两个不同场景，少量独立评估样本 | 一个主场景深入，第二场景验证泛化，清楚标注回放 |

已有开源 PR 分析、文档解析、检索或 Agent 工具可直接复用其成熟能力。Dify Workflow 或团队熟悉的轻量服务可以承载任务。模块边界先用普通输入/输出契约明确；最小有序 projection checkpoint、有界任务调度和 best-effort 后台 Dream；不做通用插件注册市场、复杂调度、微服务拆分、多租户或用户权限系统、多框架集成或大规模图谱平台。POC 使用一个共享 Belief Space，所有角色和参与者共享已准入认知与证据的读取，不引入 Tenant、Workspace、Account、Auth、Access Labels、Audience、RBAC 或 ACL；仅保留可信角色身份、来源 attribution 和领域写入约束。具体存储/LLM/语言/框架选择由工程验证决定。

可以固定演示输入、触发方式、授权样例、事件顺序、人员映射和可视化表现方式。**不能固定结论、匹配出的认知、判断依据、反馈产生的认知变更与后续真实复用。** 概念官网可以动画模拟，但产品 POC 现场必须说明何为真实运行、何为记录回放，何为概念示意。

P1（仅有余力）：额外授权入口、真实 Webhook/通知、更多真实投影适配、受控的扩大探索、新来源补充。选择一项能进一步证明价值的能力即可，不应抢占 P0 资源。无需夸大「实时」或承诺所有企业信息都会覆盖。

### 11.2 纵向里程碑（18 天参考）

| 时间 | 交付目标 | 验收门槛 |
|---|---|---|
| Day 1–3 | 明确主/次示意来源、四维逻辑合同、kind/state、source、mutation/read/trigger/sync/review/trace executable contracts、最小持久化和角色 I/O；定义小型评估集 | 能存取一条真实来源、创建带出处的 Belief 并从界面/CLI 读取 |
| Day 4–8 | 打通输入 → Interpreter → Lifecycle → 一个可用增量投影/查询 → Investigator → 候选推断与 Trace；同步实现最小下钻 UI | 能处理新输入，真的找到相关认知且提出可追溯差异，可在无关时不提示 |
| Day 9–12 | 完成反馈 → revision → 投影更新 → 后续事件使用新认知；可查看历史判断和前后对照 | 最关键生死线：held-out 对照有真实的新增认知 revision 使用，例外不误泛化，证据可核验 |
| Day 13–15 | 第二场景验证，最小 Dream、滞后/并发/循环测试、Alert 信息流与 Belief Inspector；有余力才加一项 P1 | 同一模型与通用角色处理单产品意图变化；主 Demo 可可靠重演 |
| Day 16–18 | 冻结功能，执行小样本验收、修复、演练，准备清楚标注的回放 | 真实输出和限制完整，演示清楚，不能用动画代替核心能力 |

如工期缩短，砍 P1、多投影、多入口、复杂 UI；保留真实提取/推断、反馈/持久化、复用实验及 Trace。前后端从第一阶段共同定义溯源合同，不等后端结束再补假证据。

### 11.3 POC 可核验验收表

| ID | 验收行为 | 通过标准 |
|---|---|---|
| C1 Source | 来源、范围与实际观察 | 输入至少两份独立证据，可点击准确出处；未观察到不等于不存在 |
| C2 Atom | 同一四维 Belief | Observed、Asserted、Inferred 共用语义结构；kind/state/版本/依据可核对 |
| C3 Associations | 新 CE 事件定位相关认知 | 基于真实检索找到可能相关的 EE 观察和共享契约，或如实报告缺失 |
| C4 Inference | 从实际证据和前提得出待验证差异 | 推断引用真实、说明未知；不强行把每个事件判定为 Bug |
| C5 Lifecycle | 创建、强化、修订、退役 | 真实人类解释形成新的可追踪声明；Dream 修订 Inferred 或在有依据时退役旧认知，保留以前的版本 |
| C6 Reuse | Counterfactual held-out 对照 | 同一初始认知、新事件、模型与 Harness 下，Control 无反馈、World A/B 接收不同反馈；验证反馈形成、检索、具体 revision 采纳和最终判断，真实记录未知和失败 |
| C7 Scope | 知识不误泛化 | 同范围已知例外可合理使用；范围外不被无条件抑制 |
| C8 Generality | 单产品意图变化 | 复用同一 Belief、Interpreter、Investigator 与 Lifecycle 合同，而非另写领域引擎 |
| C9 Trace | 查看真实判断来源与认知版本 | 可下钻原始片段、实际输入、引用前提、推断、反馈、新旧 revision |
| C10 Two Worlds | 认知和现实独立演进 | 人确认问题不意味着现实已修复；新实现证据才能改变观测 |
| C11 Replacement | 角色与资产之间解耦 | 至少在代码契约中能替换一处处理实现或重建投影；canonical ID/revision/来源不随替换丢失，不要求多套真实框架全部适配 |
| C12 Real Operation | 真实运行或清楚标记回放 | 真实分析可记录、可回放；模拟结果、失败、未知如实呈现 |
| C13 Runtime | 批处理、触发及并行安全 | 时间或条数达到触发；重复 operation/task 不重复提交；并行 revision 冲突无静默覆盖；内部输出不无限自触发 |
| C14 Projection Sync | 独立 checkpoint 与 freshness | 两个轻量投影或测试 adapter 不同进度；有界等待后使用当前可用状态、记录实际 checkpoint；重放重建不改 canonical ID/revision |
| C15 Dream | 增量整理与历史 | bounded seed 邻域仅合并真正等价的 Inferred 并保留来源；退役默认不检索、历史可查；不同 scope 的具体认知不丢失 |
| C16 Alerts & Conversation | 两种曝光、统一溯源、确认后的反馈 | 至少一条只进入信息流与一条主动通知的 Alert；皆可搜、过滤、核对 exact refs 到 source；已读/未读只是个人展示状态；经明确确认的反馈产生具体 assertions 且后续复用，并可追溯到对话记录与引用；阅读、标记、只读提问和未确认的讨论不改 cognitions，提交反馈不改历史 Alert |

采用 §9.5 的一组固定 Counterfactual Evaluation 作为最小 Ground Truth，事前确定输入、各世界反馈、预期判断及溯源核验项。范围外反例与第二场景仍按 C7/C8 验证，不要求扩大为固定数量的 benchmark。可重复模型调用排查随机性，但不因结果不理想更改既定 prompt、seed、样本或预期以求通过。POC 不宣称生产统计准确率；后续真实试点再测有用提醒比例、复核时间和重复误报率。

---

## 12. 给实现 Agent 的设计上下文与后续 Spec 边界

先对齐产品意图，再选择实现。读完本文件与主页后，应能回答这五个问题：

1. 为什么一次跨仓库 PR 检查不是核心产品？真正积累下来的资产是什么？
2. 同一个 Belief 如何表达观察、声明、假设；为什么要有四维、kind、state、revision 和依据？
3. Observed World 与 Believed World 之间的差异为什么不一定是错，又如何通过人类反馈演进？
4. Provider / Interpreter、Investigator、Dream、Lifecycle Manager、Cognitive Interface、Memory Projections 各自负责什么，哪些实现可以被替换，哪个部分不能有独立认知事实源？
5. 怎样通过真实前端溯源和新事件对照证明反馈被学习而非仅修改通知？

[Architecture](architecture.md) 保存已确认的英文工程边界；后续技术 Spec 及可执行契约应从本设计背景和架构边界推导，而不是复制本文的逻辑示例。技术 Agent 的第一份设计应包含：最小物理数据模型与字段理由；Provider、Investigator、Dream 及共享读/写合同的纵向流程；源/认知 revision/真实分析 Trace 的保存；一个最简检索/投影实现选择与后续替换边界；两个演示场景的读写与反馈顺序；P0 验收与版本实验。

前端 Agent 的第一份设计应围绕 Judgment → Alert → Trace → Source / Belief，以及 Conversation → 确认反馈 → 新认知 → Next Judgment，说明每种状态、节点与交互所对应的真实记录，优先做一个工作台最小闭环。风格可参考主页，但不能用静态示意代替真实运行记录。

任何新增持久化领域模型、字段、枚举、服务、特殊关系或工作流，都要先指出它在第 11 节解决了哪个必需验收；不能仅凭未来可能的扩展而先构建复杂体系。业务领域的天然差异优先以自然语言表达与范围复核解决；通用能力等 POC 验证后再演进。

### 12.1 当前已确定 / 尚待工程验证

| 已经确定的产品设计方向 | 尚待工程验证 |
|---|---|
| Belief 是唯一认知原子，四维自然语言，开发者控制的 kind、少量 state、可追溯 revision | 具体持久化 schema、索引及模型调用格式 |
| 两个认知视图、差异发现、人类解释、反馈实际复用 | 检索召回与精度、比较质量、触发阈值和预算 |
| Provider（含 Interpreter）、Investigator、Dream 三个独立可替换职责，共享 Lifecycle Manager | 具体 SDK、提示词与模型/算法选择，Provider 原子准入的物理实现 |
| canonical Belief Space 与可替换派生 Memory Projections、统一读取 | 具体适配器/框架、checkpoint 与重建性能 |
| 不可改写的 Alert（信息流 + 少量通知）、独立 Conversation 与明确确认的反馈，真实可观察与溯源是 P0；差异化场景和复用实验 | 最终交互与布局、协作人手、实际日程、授权来源 |
| 不到 20 天以 POC 验证核心命题；单一共享 Belief Space | 生产级多租户、用户权限体系、实时覆盖能力与实际业务指标（均非 POC 需求） |

本文保存的是当前产品意图、设计依据与 POC 验收目标，综合早期讨论、既有 BRD、逻辑架构和概念主页。已确定的逻辑语义及职责不是最终实现、运行结果或已证实的技术兼容性。后续具体 Spec 应在各任务中独立形成，引用需求的来源章节、明确可执行合同与验收条件，并通过实际验证修正设计。不要将历史讨论中未采用的方案当成当前约束。

**最终验收问句：用户能否从这一次主动提出的判断，追溯系统使用的证据与认知，给出一条解释，并在下一次真正发生的分析中看见该解释准确地被学习和复用？**

