# Tool System

## Tool categories

| Category | Storage | Loading |
|---|---|---|
| Pi built-in | Embedded Pi SDK | Enabled by name: `read`, `write`, `edit`, `bash`, `grep`, `find`, `ls` |
| Buddy built-in | Buddy source | Runtime-injected, for example `graph_submit` |
| User Tool | nearest project `.buddy/definitions/tools/<id>/`, then global fallback | Loaded only when referenced by the active Agent/Node; frozen into the global Run Snapshot |

A Skill is a Markdown instruction package. A Tool is executable capability and therefore carries a larger trust boundary. Project-first reads and project-default writes apply; pass `--global` for global mutations. Runtime/auth remain global.

## Package format

```text
business_query/
├── tool.json
├── index.ts
├── client.ts
└── references/
```

`tool.json` is inspectable without executing code:

```json
{
  "id": "business_query",
  "name": "Business Query",
  "version": "1.0.0",
  "entry": "./index.ts",
  "description": "Query business records",
  "permissions": ["network"]
}
```

The entry default-exports a factory. Buddy supplies Pi's official `defineTool` API and TypeBox's `Type` builder, so a Tool package does not need to resolve Buddy's internal dependencies:

```ts
export default ({ defineTool, Type }) => defineTool({
  name: "business_query",
  label: "Business Query",
  description: "Query business records",
  parameters: Type.Object({ query: Type.String() }),
  async execute(_toolCallId, params) {
    const result = await query(params.query);
    return {
      content: [{ type: "text", text: JSON.stringify(result) }],
      details: { result },
    };
  },
});
```

The manifest ID and exported Tool name must match.

## Authoring commands

```bash
buddy help tool
buddy tool validate ./business_query/tool.json
buddy tool create --file ./business_query/tool.json
buddy tool update --file ./business_query/tool.json
buddy tool list
buddy tool export business_query
buddy tool delete business_query
```

## Agent authorization

```json
{
  "id": "business-analyst",
  "version": "1.0.0",
  "tools": ["read", "business_query"]
}
```

The Agent list is its maximum capability set. A Graph Node may narrow this list but cannot add another Tool.

```json
{
  "analyze": {
    "agent": "business-analyst",
    "tools": ["read"]
  }
}
```

Buddy always injects `graph_submit` as a Runtime protocol Tool.

## Installation, loading, and Snapshot

1. `buddy tool validate` validates `tool.json` without importing `index.ts`.
2. `buddy tool create` copies the package into global Buddy definitions.
3. Run compilation verifies every non-built-in Tool referenced by an Agent exists.
4. Buddy copies referenced Tool packages into the Run Snapshot.
5. A Worker imports only Tools active for its Node.
6. The factory creates an official Pi Tool definition.
7. The Worker verifies the exported name before creating `AgentSession`.

Updates to the global Tool do not affect an already-created Run.

## Security

A user Tool is trusted executable code with Worker process permissions. JSON Schema validation proves shape, not safety.

Initial rules:

- never auto-execute every installed Tool;
- load only explicit Agent/Node references;
- reject entries escaping the package directory;
- display declared permissions;
- freeze source and hash in the Run Snapshot;
- do not place secrets in Tool source or manifests;
- install only reviewed packages.

Process/container sandboxing and enforceable permission policies remain future hardening work.
