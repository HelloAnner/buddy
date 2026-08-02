# Graph Engineering 理念

Buddy 的核心理念是 **Graph Engineering**：先把可重复的复杂任务工程化为经过设计、校验并持久化的固定 Graph，再由确定性的 Runtime 按图执行，而不是每次接到自然语言需求后临时生成 Workflow。Buddy 采用 **Coding Agent + CLI First** 的交互方式：开发者和用户主要借助 Coding Agent 操作 `buddy` CLI，完成 Graph、Agent、Prompt 等定义的创建、修改、安装，以及后续的执行、检查、审批和控制。所有核心能力都必须优先通过稳定、可组合、机器可读的 CLI 与 JSON 接口完整暴露，产品设计和开发流程也应优先保证 Coding Agent 能够端到端操作。TUI 可以保留为可选功能，但不是推荐入口，不应成为能力设计、实现或验证的优先路径。自然语言可以帮助 Coding Agent 选择和操作已有 Graph，但不会在运行时重新设计 Workflow。简而言之，**灵活性存在于 Graph 的工程阶段，确定性存在于 Graph 的执行阶段，而 Coding Agent 驱动的 CLI 是贯穿全生命周期的首要操作界面。**

# 开发提交约定

开发本项目的每一个大型功能时，Coding Agent 可以自行执行 Git commit 和 push，无需逐次等待用户确认。应在功能形成可运行、可验证的阶段性成果并通过相关检查后及时提交和推送，保持提交内容聚焦、提交信息清晰；不得使用强制推送或改写已发布历史，除非用户明确要求。

每一个大型功能开发完成后，必须先在本地执行 `make install`。功能测试不得直接使用源码入口或临时构建产物，而应先完成真实安装，再通过本机全局的 `buddy` CLI 验证实际用户路径；只有安装和全局 CLI 测试通过后，才能将该功能视为完成并提交。
