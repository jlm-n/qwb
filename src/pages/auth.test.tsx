import App from '@/App'
import { qwbFetch } from '@/api/qwbFetch'
import { checkSessionResponse } from '@/lib/sessionDiagnostics'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AccountPage, EnrollPage, LoginPage } from './auth.tsx'

const auth = vi.hoisted(() => ({
	useSession: vi.fn(),
	signIn: { passkey: vi.fn(), username: vi.fn() },
	passkey: { addPasskey: vi.fn() },
	signOut: vi.fn(),
}))
vi.mock('@/lib/authClient', () => ({ authClient: auth }))

const refetch = vi.fn(async () => undefined)
const invitation = 'invitation-fixture'

function renderAt(path: string, page: ReactNode) {
	return render(<MemoryRouter initialEntries={[path]}>{page}</MemoryRouter>)
}

function signInAs(role: 'admin' | 'member') {
	auth.useSession.mockReturnValue({ data: { user: { username: 'qwb-user', role } }, isPending: false, error: null, refetch })
}

beforeEach(() => {
	auth.useSession.mockReturnValue({ data: null, isPending: false, error: null, refetch })
	auth.passkey.addPasskey.mockResolvedValue({ error: null })
	auth.signIn.passkey.mockResolvedValue({ error: null })
})

afterEach(() => {
	cleanup()
	vi.resetAllMocks()
	vi.unstubAllGlobals()
	checkSessionResponse('/api/auth/get-session', Response.json(null))
})

it('offers only passkeys when the Go server disables password sign-in', () => {
	checkSessionResponse('/api/auth/get-session', Response.json(null, { headers: { 'X-QWB-Password-Signin': 'disabled' } }))
	renderAt('/login', <LoginPage />)
	expect(screen.getByRole('button', { name: 'Sign in with a passkey' })).toBeTruthy()
	expect(screen.queryByRole('button', { name: 'Administrator sign-in' })).toBeNull()
})

it('shows the local development session without account credential controls', () => {
	auth.useSession.mockReturnValue({
		data: { user: { username: 'local-dev', role: 'admin', localDevelopment: true } },
		isPending: false,
		error: null,
		refetch,
	})
	renderAt('/account', <AccountPage />)
	expect(screen.getByText('Authentication is disabled for local development.')).toBeTruthy()
	expect(screen.queryByRole('button', { name: 'Add a passkey' })).toBeNull()
	expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull()
})

it('gates private library routes before reading torrent or media data', async () => {
	const request = vi.fn()
	vi.stubGlobal('fetch', request)
	renderAt('/library/files', <App />)
	await screen.findByRole('heading', { name: 'Sign in to QWB' })
	const passkey = screen.getByRole('button', { name: 'Sign in with a passkey' })
	fireEvent.click(passkey)
	await waitFor(() => expect(auth.signIn.passkey).toHaveBeenCalledOnce())
	expect(request).not.toHaveBeenCalled()
})

it('shows password sign-in directly when the browser is outside a secure context', async () => {
	vi.stubGlobal('isSecureContext', false)
	auth.signIn.username.mockResolvedValue({ error: null })
	renderAt('/login', <LoginPage />)
	const username = screen.getByLabelText('Username')
	const password = screen.getByLabelText('Password')
	expect(screen.queryByRole('button', { name: 'Administrator sign-in' })).toBeNull()
	expect(screen.queryByRole('button', { name: 'Sign in with a passkey' })).toBeNull()
	expect(screen.getByText('Passkeys require HTTPS or a localhost address.')).toBeTruthy()
	fireEvent.change(username, { target: { value: 'qwb-admin' } })
	fireEvent.change(password, { target: { value: 'fixture-password' } })
	fireEvent.submit(username.closest('form') as HTMLFormElement)
	await waitFor(() => expect(refetch).toHaveBeenCalledOnce())
	expect(auth.signIn.username).toHaveBeenCalledExactlyOnceWith({ username: 'qwb-admin', password: 'fixture-password' })
})

it('keeps the password form usable by keyboard inside the administrator disclosure', async () => {
	auth.signIn.username.mockResolvedValue({ error: null })
	renderAt('/login', <LoginPage />)
	const disclosure = screen.getByRole('button', { name: 'Administrator sign-in' })
	expect(disclosure.getAttribute('aria-expanded')).toBe('false')
	expect(screen.queryByRole('button', { name: 'Sign in with password' })).toBeNull()
	disclosure.focus()
	fireEvent.keyDown(disclosure, { key: 'Enter', code: 'Enter' })
	fireEvent.keyUp(disclosure, { key: 'Enter', code: 'Enter' })
	const username = screen.getByLabelText<HTMLInputElement>('Username')
	const password = screen.getByLabelText<HTMLInputElement>('Password')
	expect(disclosure.getAttribute('aria-expanded')).toBe('true')
	expect(username.form?.noValidate).toBe(false)
	expect(username.required).toBe(true)
	expect(password.getAttribute('autocomplete')).toBe('current-password')
	fireEvent.change(username, { target: { value: 'qwb-admin' } })
	fireEvent.change(password, { target: { value: 'fixture-password' } })
	fireEvent.click(disclosure)
	expect(screen.queryByRole('button', { name: 'Sign in with password' })).toBeNull()
	fireEvent.click(disclosure)
	expect(screen.getByLabelText<HTMLInputElement>('Username').value).toBe('qwb-admin')
	fireEvent.submit(username.closest('form') as HTMLFormElement)
	await waitFor(() =>
		expect(auth.signIn.username).toHaveBeenCalledExactlyOnceWith({ username: 'qwb-admin', password: 'fixture-password' })
	)
})

it.each(['/login', '/library/files', `/enroll?token=${invitation}`])('shows session diagnostics and a retry at %s', async (path) => {
	const message = 'Open QWB at http://127.0.0.1:5173.'
	auth.useSession.mockReturnValue({ data: null, isPending: false, error: { code: 'WRONG_ORIGIN', message }, refetch })
	renderAt(path, <App />)
	expect((await screen.findByRole('alert')).textContent).toBe(message)
	fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
	expect(refetch).toHaveBeenCalledOnce()
})

it('exchanges the invitation in a POST before starting passkey registration', async () => {
	const request = vi.fn().mockResolvedValue(Response.json({ ok: true }))
	vi.stubGlobal('fetch', request)
	renderAt(`/enroll?token=${invitation}`, <EnrollPage />)
	fireEvent.click(screen.getByRole('button', { name: 'Create your passkey' }))
	await waitFor(() => expect(auth.passkey.addPasskey).toHaveBeenCalledExactlyOnceWith({ createSession: true }))
	expect(request).toHaveBeenCalledExactlyOnceWith('/api/auth/qwb/enrollment', {
		method: 'POST',
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ token: invitation }),
	})
})

it('revalidates the browser session when the protected API returns 401', async () => {
	signInAs('member')
	const request = vi
		.fn()
		.mockImplementation((input) =>
			String(input).endsWith('/api/library/v1/status')
				? Promise.resolve(Response.json({ roots: [], scanning: false, torrentInventory: 'ready' }))
				: Promise.resolve(new Response(null, { status: 401 }))
		)
	vi.stubGlobal('fetch', request)
	renderAt('/account', <App />)
	await screen.findByRole('heading', { name: 'Account' })
	await qwbFetch('/api/v2/torrents/info')
	await waitFor(() => expect(refetch).toHaveBeenCalledOnce())
})

it('stays on enrollment with guidance when an invitation has expired', async () => {
	vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 400 })))
	renderAt(`/enroll?token=${invitation}`, <EnrollPage />)
	fireEvent.click(screen.getByRole('button', { name: 'Create your passkey' }))
	expect((await screen.findByRole('alert')).textContent).toContain('Ask your administrator for a new link')
	expect(auth.passkey.addPasskey).not.toHaveBeenCalled()
})

it('leaves the invitation unused when the browser cannot register a passkey', () => {
	vi.stubGlobal('isSecureContext', false)
	const request = vi.fn()
	vi.stubGlobal('fetch', request)
	renderAt(`/enroll?token=${invitation}`, <EnrollPage />)
	expect(screen.getByText('Passkeys require HTTPS or a localhost address.')).toBeTruthy()
	expect(screen.queryByRole('button', { name: 'Create your passkey' })).toBeNull()
	expect(request).not.toHaveBeenCalled()
})

it('asks the current user to sign out before accepting a new invitation', () => {
	signInAs('admin')
	const request = vi.fn()
	vi.stubGlobal('fetch', request)
	renderAt(`/enroll?token=${invitation}`, <EnrollPage />)
	expect(screen.getByRole('button', { name: 'Sign out to accept invitation' })).toBeTruthy()
	expect(screen.queryByRole('button', { name: 'Create your passkey' })).toBeNull()
	expect(request).not.toHaveBeenCalled()
})

it('lets the administrator generate an invitation link with the token in the URL fragment', async () => {
	signInAs('admin')
	const request = vi.fn().mockResolvedValue(Response.json({ token: invitation, expiresAt: '2026-01-01T10:00:00Z' }))
	vi.stubGlobal('fetch', request)
	renderAt('/account', <AccountPage />)
	const username = screen.getByLabelText('Invitee username')
	fireEvent.change(username, { target: { value: 'friend' } })
	fireEvent.submit(username.closest('form') as HTMLFormElement)
	const link = (await screen.findByLabelText('Invitation link')) as HTMLInputElement
	expect(new URL(link.value).hash).toBe(`#/enroll?token=${invitation}`)
	expect(request).toHaveBeenCalledExactlyOnceWith('/api/auth/qwb/invitations', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username: 'friend' }),
	})
})

it('offers passkeys and sign-out without invitation administration for ordinary users', () => {
	signInAs('member')
	renderAt('/account', <AccountPage />)
	expect(screen.getByRole('button', { name: 'Add a passkey' })).toBeTruthy()
	expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
	expect(screen.queryByRole('button', { name: 'Create invitation' })).toBeNull()
})

it('keeps sign-out available without generating unusable invitation links over plain HTTP', () => {
	vi.stubGlobal('isSecureContext', false)
	signInAs('admin')
	renderAt('/account', <AccountPage />)
	expect(screen.getByText('Passkeys require HTTPS or a localhost address.')).toBeTruthy()
	expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
	expect(screen.queryByRole('button', { name: 'Add a passkey' })).toBeNull()
	expect(screen.queryByRole('button', { name: 'Create invitation' })).toBeNull()
})
