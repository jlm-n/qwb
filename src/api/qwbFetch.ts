export const sessionRequiredEvent = 'qwb:session-required'

export async function qwbFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const response = await fetch(input, init)
	if (response.status === 401) {
		window.dispatchEvent(new Event(sessionRequiredEvent))
	}
	return response
}
