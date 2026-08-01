export default ({ defineTool, Type }) => defineTool({
  name: "text_transform",
  label: "Text Transform",
  description: "Transform text to uppercase or lowercase",
  parameters: Type.Object({
    text: Type.String(),
    operation: Type.String({ description: "uppercase or lowercase" }),
  }),
  async execute(_toolCallId, params) {
    const text = params.operation === "uppercase" ? params.text.toUpperCase() : params.text.toLowerCase();
    return { content: [{ type: "text", text }], details: { text } };
  },
});
