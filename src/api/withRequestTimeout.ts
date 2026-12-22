export async function withRequestTimeout<Result>(
	signal: AbortSignal,
	request: (signal: AbortSignal) => Promise<Result>,
	timeoutMs = 15_000
): Promise<Result> {
	signal.throwIfAborted()
	const controller = new AbortController()
	const abort = () => controller.abort(signal.reason)
	signal.addEventListener('abort', abort, { once: true })
	const timeout = setTimeout(() => controller.abort(new DOMException('The request timed out.', 'TimeoutError')), timeoutMs)
	try {
		const result = await request(controller.signal)
		controller.signal.throwIfAborted()
		return result
	} catch (error) {
		controller.signal.throwIfAborted()
		throw error
	} finally {
		clearTimeout(timeout)
		signal.removeEventListener('abort', abort)
	}
}
