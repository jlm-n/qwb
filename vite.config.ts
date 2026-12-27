import react from '@vitejs/plugin-react'
import tsconfigPaths from 'vite-tsconfig-paths'
import { defineConfig } from 'vitest/config'

// Go checks the original Host against QWB_ORIGIN.
const apiProxy = { target: process.env.QWB_VITE_API_TARGET || 'http://127.0.0.1:15173', changeOrigin: false }

// https://vitejs.dev/config/
export default defineConfig({
	base: './',
	plugins: [react(), tsconfigPaths()],
	server: {
		host: 'localhost',
		port: 5173,
		strictPort: true,
		proxy: { '/api/': apiProxy, '/healthz': apiProxy },
	},
	test: {
		environment: 'jsdom',
	},
	resolve: {
		alias: {
			// /esm/icons/index.mjs only exports the icons statically, so no separate chunks are created
			'@tabler/icons-react': '@tabler/icons-react/dist/esm/icons/index.mjs',
		},
	},
})
