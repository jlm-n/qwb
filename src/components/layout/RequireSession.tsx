import { sessionRequiredEvent } from '@/api/qwbFetch'
import { authClient } from '@/lib/authClient'
import { Spinner } from '@heroui/react'
import { useEffect, useRef } from 'react'
import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { SessionCheckError } from './SessionCheckError.tsx'

export function RequireSession() {
	const { data, error, isPending, refetch } = authClient.useSession()
	const { pathname, search } = useLocation()
	const rechecking = useRef(false)

	useEffect(() => {
		function recheckSession() {
			if (rechecking.current) {
				return
			}
			rechecking.current = true
			refetch()
				.catch(() => undefined)
				.finally(() => {
					rechecking.current = false
				})
		}
		window.addEventListener(sessionRequiredEvent, recheckSession)
		return () => window.removeEventListener(sessionRequiredEvent, recheckSession)
	}, [refetch])

	if (isPending) {
		return <Spinner className="m-auto" label="Checking your QWB session" />
	}
	if (error) {
		return (
			<div className="m-auto max-w-md p-4">
				<SessionCheckError error={error} retry={refetch} />
			</div>
		)
	}
	return data ? <Outlet key={data.user.id} /> : <Navigate to="/login" replace={true} state={{ from: pathname + search }} />
}
