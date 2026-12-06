import { Input } from '@heroui/react'
import { IconSearch } from '@tabler/icons-react'

export function SearchInput({
	label,
	placeholder = label,
	value,
	onChange,
	maxLength,
	error,
}: {
	label: string
	placeholder?: string
	value: string
	onChange: (value: string) => void
	maxLength?: number
	error?: string
}) {
	return (
		<Input
			aria-label={label}
			className="w-full sm:max-w-sm"
			errorMessage={error}
			isClearable={true}
			isInvalid={Boolean(error)}
			maxLength={maxLength}
			placeholder={placeholder}
			startContent={<IconSearch aria-hidden={true} className="size-4 text-default-500" />}
			value={value}
			onValueChange={onChange}
		/>
	)
}
