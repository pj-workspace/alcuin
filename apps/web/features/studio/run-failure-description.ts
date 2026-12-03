const reasons = new Map<string, [string, string]>([
  ["provider_output_limit", ["回复已达到长度上限。", "The reply reached its length limit."]],
  ["provider_content_filtered", ["模型服务的内容过滤规则中止了这次回复。", "The model provider’s content filter stopped this reply."]],
  ["provider_empty_output", ["模型没有返回答案或文档。", "The model returned no answer or document."]],
  ["provider_incomplete_stream", ["模型服务在回复完成前结束了传输。", "The model’s response stream ended early."]],
  ["provider_response_failed", ["模型服务未能完成这次回复。", "The model provider could not finish this reply."]],
  ["runtime_interrupted", ["服务重启中断了这次回复。", "A service restart interrupted this reply."]],
  ["input_resume_failed", ["处理你的补充回答时出现问题。", "Something went wrong while processing your follow-up answer."]],
  ["approval_resume_failed", ["暂时无法确认操作结果。", "The result of the action could not be confirmed."]],
  ["tool_failed", ["工具执行失败，回复已中断。", "A tool failed before the reply was complete."]],
]);

export function failureDescription(code: unknown, zh: boolean, partial: boolean): string {
  const reason = typeof code === "string" ? reasons.get(code) : undefined;
  if (reason) return reason[zh ? 0 : 1];
  if (partial) return zh ? "上方内容是中断前生成的部分回复。" : "The text above is the part of the reply generated before the interruption.";
  return zh ? "生成回复时遇到了问题。" : "Something went wrong while generating the reply.";
}
