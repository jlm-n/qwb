import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'
import type { z } from 'zod'

export function registerQwbTool<Args>(
	server: McpServer,
	name: string,
	description: string,
	inputSchema: z.ZodType<Args>,
	handle: (input: Args) => unknown | Promise<unknown>,
	annotations?: ToolAnnotations
) {
	return server.registerTool(name, { description, inputSchema, annotations }, async (input) => {
		try {
			const data = await handle(input)
			const structuredContent =
				data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : { result: data ?? null }
			return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent }
		} catch (error) {
			return { content: [{ type: 'text', text: error instanceof Error ? error.message : 'The QWB tool failed.' }], isError: true }
		}
	})
}
