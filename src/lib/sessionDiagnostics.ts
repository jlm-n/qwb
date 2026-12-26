export const authBasePath = '/api/auth'

const missingSessionApi = 'QWB_SESSION_API_UNAVAILABLE'
let passwordSignIn = true

export function allowsPasswordSignIn() {
	return passwordSignIn
}

export function checkSessionResponse(url: URL | string, response: Response): Response | undefined {
	if (new URL(url, window.location.origin).pathname !== `${authBasePath}/get-session`) {
		return
	}
	const contentType = response.headers.get('content-type')?.toLowerCase()
	if (response.status === 404 || (response.ok && !contentType?.startsWith('application/json'))) {
		return Response.json({ code: missingSessionApi }, { status: 502 })
	}
	if (response.ok) {
		passwordSignIn = response.headers.get('x-qwb-password-signin') !== 'disabled'
	}
}

export function sessionErrorMessage(error: unknown): string {
	if (typeof error === 'object' && error !== null) {
		if ('code' in error && error.code === missingSessionApi) {
			return `The QWB authentication API is unavailable at ${window.location.origin}. Open the QWB server URL, or start it with pnpm dev for local development.`
		}
		if ('code' in error && error.code === 'WRONG_ORIGIN' && 'message' in error && typeof error.message === 'string' && error.message) {
			return error.message
		}
		if ('status' in error && typeof error.status === 'number' && error.status > 0) {
			return `QWB could not check your session (HTTP ${error.status}). Check the server and try again.`
		}
	}
	return 'Could not reach the QWB authentication API. Check the server and try again.'
}
