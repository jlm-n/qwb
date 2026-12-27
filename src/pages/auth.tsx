import { qwbFetch } from '@/api/qwbFetch'
import { SessionCheckError } from '@/components/layout/SessionCheckError'
import { authClient } from '@/lib/authClient'
import { allowsPasswordSignIn } from '@/lib/sessionDiagnostics'
import { Accordion, AccordionItem, Alert, Button, Chip, Form, Image, Input, Link, Spinner } from '@heroui/react'
import { IconKey, IconLink, IconLogout, IconUserCircle } from '@tabler/icons-react'
import { type FormEvent, type ReactNode, useState } from 'react'
import { Navigate, Link as RouterLink, useLocation, useNavigate, useSearchParams } from 'react-router-dom'

const internalPath = /^\/(?![/\\])/
const passkeyIcon = <IconKey size={18} aria-hidden={true} />

function AuthCard({ title, children }: { title: string; children: ReactNode }) {
	return (
		<main className="grid min-h-0 flex-1 place-items-center overflow-auto p-6 sm:p-8">
			<section className="qwb-content-card flex w-full max-w-sm flex-col gap-4 p-4 sm:p-6">
				<div className="grid justify-items-start gap-4">
					<Image
						alt=""
						src={`${import.meta.env.BASE_URL}qwb-icon.png`}
						width={42}
						height={42}
						radius="none"
						removeWrapper={true}
						disableAnimation={true}
						disableSkeleton={true}
					/>
					<h1 className="qwb-page-title">{title}</h1>
				</div>
				{children}
			</section>
		</main>
	)
}

function AuthError({ children }: { children?: string }) {
	return children ? <Alert color="danger" variant="flat" hideIcon={true} description={children} /> : null
}

function useAuthAction() {
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string>()
	async function run(action: () => Promise<void>) {
		setBusy(true)
		setError(undefined)
		try {
			await action()
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : 'The authentication request failed.')
		} finally {
			setBusy(false)
		}
	}
	return { busy, error, run }
}

function PasskeyContextNotice() {
	return <p className="text-small text-default-600">Passkeys require HTTPS or a localhost address.</p>
}

export function LoginPage() {
	const { state } = useLocation()
	const { data: session, isPending, error: sessionError, refetch } = authClient.useSession()
	const { busy, error, run } = useAuthAction()
	const [username, setUsername] = useState('')
	const [password, setPassword] = useState('')
	const [passwordOpen, setPasswordOpen] = useState(false)
	const from = typeof state?.from === 'string' && internalPath.test(state.from) ? state.from : '/'
	const canUsePasskeys = window.isSecureContext !== false

	async function signInWithPasskey() {
		const result = await authClient.signIn.passkey()
		if (result.error) {
			throw new Error(result.error.message || 'Could not sign in with that passkey.')
		}
		await refetch()
	}

	function signInWithPassword(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		run(async () => {
			const result = await authClient.signIn.username({ username: username.trim(), password })
			if (result.error) {
				throw new Error('Could not sign in with those credentials.')
			}
			setPassword('')
			await refetch()
		})
	}

	if (isPending) {
		return <Spinner className="m-auto" label="Checking your QWB session" />
	}
	if (sessionError) {
		return (
			<AuthCard title="Sign in to QWB">
				<SessionCheckError error={sessionError} retry={refetch} />
			</AuthCard>
		)
	}
	if (session) {
		return <Navigate to={from} replace={true} />
	}
	const passwordForm = allowsPasswordSignIn() && (
		<Form validationBehavior="native" className="flex flex-col items-stretch gap-3" onSubmit={signInWithPassword}>
			<Input
				label="Username"
				name="username"
				autoComplete="username"
				value={username}
				onValueChange={setUsername}
				isRequired={true}
			/>
			<Input
				label="Password"
				name="password"
				type="password"
				autoComplete="current-password"
				value={password}
				onValueChange={setPassword}
				isRequired={true}
			/>
			<Button type="submit" variant="bordered" isDisabled={busy}>
				Sign in with password
			</Button>
		</Form>
	)
	return (
		<AuthCard title="Sign in to QWB">
			{canUsePasskeys ? (
				<>
					<Button
						color="primary"
						className="min-h-11 font-semibold"
						startContent={passkeyIcon}
						isDisabled={busy}
						onPress={() => run(signInWithPasskey)}
					>
						Sign in with a passkey
					</Button>
					{passwordForm && (
						<Accordion
							className="px-0"
							isCompact={true}
							disableAnimation={true}
							keepContentMounted={true}
							selectedKeys={passwordOpen ? ['password'] : []}
							onSelectionChange={(keys) => setPasswordOpen(keys === 'all' || keys.has('password'))}
							itemClasses={{
								title: 'text-small font-semibold',
								trigger: 'min-h-11 rounded-medium border border-divider px-3 py-1',
								content: 'p-0',
							}}
						>
							<AccordionItem key="password" title="Administrator sign-in">
								<div hidden={!passwordOpen} className="pt-2">
									{passwordForm}
								</div>
							</AccordionItem>
						</Accordion>
					)}
				</>
			) : (
				<>
					{passwordForm}
					<PasskeyContextNotice />
				</>
			)}
			<AuthError>{error}</AuthError>
		</AuthCard>
	)
}

export function EnrollPage() {
	const [params] = useSearchParams()
	const token = params.get('token')
	const navigate = useNavigate()
	const { data: session, isPending, error: sessionError, refetch } = authClient.useSession()
	const { busy, error, run } = useAuthAction()

	async function enroll(invitation: string) {
		const exchange = await fetch('/api/auth/qwb/enrollment', {
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ token: invitation }),
		})
		if (!exchange.ok) {
			throw new Error('This invitation is unavailable. Ask your administrator for a new link.')
		}
		const result = await authClient.passkey.addPasskey({ createSession: true })
		if (result.error) {
			throw new Error(result.error.message || 'Could not create the passkey.')
		}
		await refetch()
		navigate('/', { replace: true })
	}

	if (isPending) {
		return <Spinner className="m-auto" label="Checking your QWB session" />
	}
	if (sessionError) {
		return (
			<AuthCard title="Join QWB">
				<SessionCheckError error={sessionError} retry={refetch} />
			</AuthCard>
		)
	}
	if (session?.user.localDevelopment) {
		return <Navigate to="/" replace={true} />
	}
	return (
		<AuthCard title="Join QWB">
			{token ? (
				window.isSecureContext === false ? (
					<PasskeyContextNotice />
				) : session ? (
					<Button
						isLoading={busy}
						onPress={() =>
							run(async () => {
								const result = await authClient.signOut()
								if (result.error) {
									throw new Error('Could not sign out. Try opening the invitation in a private window.')
								}
								await refetch()
							})
						}
					>
						Sign out to accept invitation
					</Button>
				) : (
					<Button
						color="primary"
						className="min-h-11 font-semibold"
						startContent={passkeyIcon}
						isLoading={busy}
						onPress={() => run(() => enroll(token))}
					>
						Create your passkey
					</Button>
				)
			) : (
				<AuthError>The invitation link is missing its token.</AuthError>
			)}
			<AuthError>{error}</AuthError>
			<Link as={RouterLink} to="/login" size="sm" underline="hover" className="self-center">
				Back to sign in
			</Link>
		</AuthCard>
	)
}

function Invitations() {
	const { busy, error, run } = useAuthAction()
	const [username, setUsername] = useState('')
	const [invitation, setInvitation] = useState<{ link: string; expiresAt: string }>()
	const [copied, setCopied] = useState(false)

	function createInvitation(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		setInvitation(undefined)
		setCopied(false)
		run(async () => {
			const response = await qwbFetch('/api/auth/qwb/invitations', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ username: username.trim() }),
			})
			const data = await response.json().catch(() => undefined)
			if (!(response.ok && typeof data?.token === 'string' && typeof data?.expiresAt === 'string')) {
				throw new Error(typeof data?.message === 'string' ? data.message : 'Could not create the invitation.')
			}
			const url = new URL(document.baseURI)
			url.hash = `/enroll?${new URLSearchParams({ token: data.token })}`
			setInvitation({ link: url.href, expiresAt: data.expiresAt })
			setUsername('')
		})
	}

	return (
		<section className="flex flex-col gap-3" aria-labelledby="invitation-heading">
			<h2 className="font-semibold" id="invitation-heading">
				Invite a user
			</h2>
			<Form
				validationBehavior="native"
				className="qwb-content-card flex flex-col items-stretch gap-3 p-4"
				onSubmit={createInvitation}
			>
				<Input
					variant="bordered"
					label="Invitee username"
					name="invitee"
					autoComplete="off"
					value={username}
					onValueChange={setUsername}
					isRequired={true}
				/>
				<Button
					type="submit"
					color="primary"
					className="min-h-11 font-semibold"
					startContent={<IconLink size={17} aria-hidden={true} />}
					isLoading={busy}
				>
					Create invitation
				</Button>
			</Form>
			{invitation && (
				<>
					<div className="flex flex-wrap items-center gap-2">
						<Input className="min-w-36 flex-1" label="Invitation link" value={invitation.link} isReadOnly={true} />
						{navigator.clipboard && (
							<Button
								onPress={() =>
									run(async () => {
										await navigator.clipboard.writeText(invitation.link)
										setCopied(true)
									})
								}
							>
								{copied ? 'Copied' : 'Copy link'}
							</Button>
						)}
					</div>
					<p className="text-small text-default-600">
						Expires <time dateTime={invitation.expiresAt}>{new Date(invitation.expiresAt).toLocaleString()}</time>
					</p>
				</>
			)}
			<AuthError>{error}</AuthError>
		</section>
	)
}

export function AccountPage() {
	const { data: session, refetch } = authClient.useSession()
	const { busy, error, run } = useAuthAction()
	const [notice, setNotice] = useState<string>()
	const canUsePasskeys = window.isSecureContext !== false

	async function addPasskey() {
		setNotice(undefined)
		const result = await authClient.passkey.addPasskey()
		if (result.error) {
			throw new Error(result.error.message || 'Could not add the passkey.')
		}
		setNotice('Passkey added.')
	}

	async function signOut() {
		const result = await authClient.signOut()
		if (result.error) {
			throw new Error('Could not sign out.')
		}
		await refetch()
	}

	if (!session) {
		return null
	}
	return (
		<section className="qwb-page-gutter mx-auto flex w-full max-w-2xl flex-col gap-5">
			<h1 className="qwb-page-title">Account</h1>
			<div className="qwb-content-card flex flex-col gap-3 p-4">
				<div className="flex min-w-0 items-center gap-3">
					<IconUserCircle size={28} aria-hidden={true} className="shrink-0" />
					<div className="min-w-0 flex-1">
						<p className="truncate font-semibold">{session.user.username ?? session.user.name}</p>
						<p className="text-small text-default-600">Signed in</p>
					</div>
					{session.user.role === 'admin' && (
						<Chip color="primary" size="sm" radius="sm" variant="flat">
							Administrator
						</Chip>
					)}
				</div>
				{session.user.localDevelopment ? (
					<p className="text-small text-default-600">Authentication is disabled for local development.</p>
				) : (
					<div className="flex flex-col gap-3 border-t border-divider pt-3">
						{canUsePasskeys && (
							<Button
								color="primary"
								className="min-h-11 font-semibold"
								startContent={passkeyIcon}
								isDisabled={busy}
								onPress={() => run(addPasskey)}
							>
								Add a passkey
							</Button>
						)}
						<Button
							variant="bordered"
							className="min-h-11 font-semibold"
							startContent={<IconLogout size={17} aria-hidden={true} />}
							isDisabled={busy}
							onPress={() => run(signOut)}
						>
							Sign out
						</Button>
					</div>
				)}
				{!(session.user.localDevelopment || canUsePasskeys) && <PasskeyContextNotice />}
				{notice && <output className="text-small">{notice}</output>}
				<AuthError>{error}</AuthError>
			</div>
			{!session.user.localDevelopment && canUsePasskeys && session.user.role === 'admin' && <Invitations />}
		</section>
	)
}
