import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import packageInfo from '../../package.json' with { type: 'json' }
import { registerAcquisitionTools } from './acquisition-tools.ts'
import type { QwbClient } from './client.ts'
import { registerLibraryTools } from './library-tools.ts'
import { registerTorrentTools } from './torrent-tools.ts'

export function createQwbMcpServer(client: QwbClient) {
	const server = new McpServer(
		{ name: 'qwb', version: packageInfo.version },
		{
			instructions:
				'QWB manages qBittorrent torrents and a local media library. Library tools use the saved inventory. Check the library status for refresh times and provider availability. Use the exact IDs returned by the tools for subsequent actions, including media keys, torrent hashes, tracker results, previews, and add jobs.',
		}
	)
	registerTorrentTools(server, client)
	registerLibraryTools(server, client)
	registerAcquisitionTools(server, client)
	return server
}
