import { IconChevronRight } from '@tabler/icons-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'

export function CollectionListRow({
	title,
	to,
	href,
	artwork,
	description,
	status,
	actions,
}: {
	title: string
	to?: string
	href?: string
	artwork: ReactNode
	description?: ReactNode
	status?: ReactNode
	actions?: ReactNode
}) {
	const summary = (
		<>
			{artwork}
			<div className="qwb-release-copy">
				<strong>{title}</strong>
				{description && <p title={typeof description === 'string' ? description : undefined}>{description}</p>}
				{status && <div className="qwb-release-state">{status}</div>}
			</div>
		</>
	)
	return (
		<div className="qwb-collection-row">
			{to ? (
				<Link to={to} className="qwb-release-link">
					{summary}
					{!actions && <IconChevronRight size={17} className="qwb-release-chevron" aria-hidden={true} />}
				</Link>
			) : href ? (
				<a href={href} target="_blank" rel="noreferrer" className="qwb-release-link">
					{summary}
				</a>
			) : (
				<div className="qwb-release-link">{summary}</div>
			)}
			{actions && <div className="qwb-collection-row-actions">{actions}</div>}
		</div>
	)
}
