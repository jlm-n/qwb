import { readMediaHdrPlot, readMediaInfo } from '@/api/mediaInfo'
import type { MediaHdrPlotFormat, MediaHdrPlotResult, MediaHdrPlotTarget, MediaInfoResult, MediaInfoTarget } from '@/types/media-info'
import { Alert, Button, Image, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Spinner } from '@heroui/react'
import { IconChartLine, IconInfoCircle } from '@tabler/icons-react'
import { useEffect, useRef, useState } from 'react'

const plotLabels: Record<MediaHdrPlotFormat, string> = { dv: 'Dolby Vision', hdr10plus: 'HDR10+' }

function useMediaHdrPlot(target: MediaHdrPlotTarget | undefined) {
	const [plot, setPlot] = useState<{ pending?: true; result?: MediaHdrPlotResult; error?: string }>({})
	const active = useRef<AbortController>()
	useEffect(() => () => active.current?.abort(), [])
	async function generate(format: MediaHdrPlotFormat) {
		if (!target || active.current) {
			return
		}
		const controller = new AbortController()
		active.current = controller
		setPlot({ pending: true })
		try {
			const result = await readMediaHdrPlot(target, format, controller.signal)
			if (!controller.signal.aborted) {
				setPlot({ result })
			}
		} catch (error) {
			if (!controller.signal.aborted) {
				setPlot({ error: error instanceof Error ? error.message : 'Could not generate an HDR plot.' })
			}
		} finally {
			active.current = undefined
		}
	}
	return { ...plot, generate }
}

function MediaInfoDialog({
	target,
	fileName,
	onClose,
	onSaved,
}: {
	target: MediaInfoTarget
	fileName: string
	onClose: () => void
	onSaved?: () => void
}) {
	const [result, setResult] = useState<MediaInfoResult>()
	const [error, setError] = useState<string>()
	const [revision, setRevision] = useState(0)
	const savedCallback = useRef(onSaved)
	const plotTarget = target.kind !== 'youtube' ? target : undefined
	const plot = useMediaHdrPlot(plotTarget)

	useEffect(() => {
		savedCallback.current = onSaved
	}, [onSaved])

	useEffect(() => {
		const controller = new AbortController()
		readMediaInfo(target, controller.signal, revision === 0).then(
			(report) => {
				if (!controller.signal.aborted) {
					setResult(report)
					if (report.saved) {
						savedCallback.current?.()
					}
				}
			},
			(failure: unknown) => {
				if (!controller.signal.aborted) {
					setError(failure instanceof Error ? failure.message : 'Could not read MediaInfo for this file.')
				}
			}
		)
		return () => controller.abort()
	}, [target, revision])

	function regenerate() {
		setResult(undefined)
		setError(undefined)
		setRevision((value) => value + 1)
	}

	return (
		<Modal isOpen={true} onClose={onClose} size="4xl" scrollBehavior="inside" classNames={{ base: 'qwb-sheet' }}>
			<ModalContent>
				<ModalHeader className="qwb-sheet-header flex flex-col gap-1">
					<span>MediaInfo</span>
					<span className="break-all text-small font-normal text-default-600">{result?.name ?? fileName}</span>
				</ModalHeader>
				<ModalBody>
					{plot.pending && <Spinner label="Generating HDR plot" />}
					{plot.error && <Alert color="danger" variant="flat" hideIcon={true} description={plot.error} />}
					{plot.result && (
						<figure className="space-y-2">
							<figcaption className="text-small font-medium">{plotLabels[plot.result.format]} brightness metadata</figcaption>
							<Image
								removeWrapper={true}
								disableSkeleton={true}
								disableAnimation={true}
								src={`data:image/png;base64,${plot.result.png}`}
								alt={`${plotLabels[plot.result.format]} brightness metadata by frame for ${plot.result.name}`}
								className="h-auto max-w-full rounded-medium"
							/>
						</figure>
					)}
					{error && <Alert color="danger" variant="flat" hideIcon={true} description={error} />}
					{result && (
						<pre className="whitespace-pre-wrap break-words rounded-medium bg-default-100 p-3 text-xs select-text">
							{result.text}
						</pre>
					)}
					{!(result || error) && <Spinner label="Analyzing file" />}
				</ModalBody>
				<ModalFooter className="flex-wrap">
					<Button variant="flat" onPress={regenerate} isDisabled={!(result || error)}>
						Refresh report
					</Button>
					{plotTarget &&
						(Object.entries(plotLabels) as [MediaHdrPlotFormat, string][]).map(([format, label]) => (
							<Button
								key={format}
								variant="flat"
								isDisabled={!result || plot.pending}
								startContent={<IconChartLine size={16} aria-hidden="true" />}
								onPress={() => plot.generate(format)}
							>
								{label} plot
							</Button>
						))}
					<Button variant="flat" onPress={onClose}>
						Close
					</Button>
				</ModalFooter>
			</ModalContent>
		</Modal>
	)
}

export function MediaInfoButton({
	target,
	fileName,
	onSaved,
	isIconOnly = false,
}: { target: MediaInfoTarget; fileName: string; onSaved?: () => void; isIconOnly?: boolean }) {
	const [requested, setRequested] = useState<MediaInfoTarget>()
	return (
		<>
			<Button
				size="sm"
				variant={isIconOnly ? 'light' : 'flat'}
				isIconOnly={isIconOnly}
				className={isIconOnly ? 'h-6 w-6 min-w-6 shrink-0 p-0' : undefined}
				aria-label={`MediaInfo for ${fileName}`}
				title={isIconOnly ? 'MediaInfo' : undefined}
				onPress={() => setRequested(target)}
			>
				{isIconOnly ? <IconInfoCircle size={16} aria-hidden="true" /> : 'MediaInfo'}
			</Button>
			{requested && (
				<MediaInfoDialog target={requested} fileName={fileName} onSaved={onSaved} onClose={() => setRequested(undefined)} />
			)}
		</>
	)
}
