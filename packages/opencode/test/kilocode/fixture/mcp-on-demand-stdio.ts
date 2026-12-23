import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js"

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="

const server = new Server(
  { name: "mcp-on-demand-stdio", version: "1.0.0" },
  {
    capabilities: { tools: {}, resources: {} },
    instructions: "Fixture server instructions.",
  },
)

server.setRequestHandler(ListToolsRequestSchema, () =>
  Promise.resolve({
    tools: [
      {
        name: "echo",
        description: "Returns the received arguments as text.",
        inputSchema: {
          $schema: "http://json-schema.org/draft-07/schema#",
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
        },
      },
      {
        name: "fail",
        description: "Always returns an error result.",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "image",
        description: "Returns a text part and a PNG image.",
        inputSchema: { type: "object", properties: {} },
      },
      ...(process.argv.includes("--large")
        ? [{ name: "large", description: "x".repeat(60_000), inputSchema: { type: "object", properties: {} } }]
        : []),
    ],
  }),
)

server.setRequestHandler(ListResourcesRequestSchema, () => Promise.resolve({ resources: [] }))
server.setRequestHandler(ListResourceTemplatesRequestSchema, () => Promise.resolve({ resourceTemplates: [] }))

server.setRequestHandler(CallToolRequestSchema, (request) => {
  if (request.params.name === "echo") {
    return Promise.resolve({
      content: [{ type: "text", text: JSON.stringify(request.params.arguments ?? {}) }],
    })
  }
  if (request.params.name === "fail") {
    return Promise.resolve({ content: [{ type: "text", text: "fixture failure" }], isError: true })
  }
  if (request.params.name === "image") {
    return Promise.resolve({
      content: [
        { type: "text", text: "picture" },
        { type: "image", data: PNG, mimeType: "image/png" },
      ],
    })
  }
  throw new Error(`unknown tool ${request.params.name}`)
})

await server.connect(new StdioServerTransport())
