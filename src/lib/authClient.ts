import { passkeyClient } from '@better-auth/passkey/client'
import { inferAdditionalFields, usernameClient } from 'better-auth/client/plugins'
import { createAuthClient } from 'better-auth/react'
import { authBasePath, checkSessionResponse } from './sessionDiagnostics.ts'

export const authClient = createAuthClient({
	basePath: authBasePath,
	fetchOptions: {
		onResponse: ({ request, response }) => checkSessionResponse(request.url, response),
	},
	plugins: [
		usernameClient(),
		passkeyClient(),
		inferAdditionalFields({
			user: {
				role: { type: 'string', input: false },
				localDevelopment: { type: 'boolean', required: false, input: false },
			},
		}),
	],
})
