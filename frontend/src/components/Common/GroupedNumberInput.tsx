import { useState, type InputHTMLAttributes } from "react";
import { useGroupedNumberInput } from "../../hooks/useGroupedNumberInput";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> & {
  value: string;
  onValueChange: (value: string) => void;
  grouped: boolean;
  onPasteError?: (message: string | null) => void;
};

/**
 * The one number text box (#3018); see `useGroupedNumberInput`. A refused paste
 * marks the box itself, so a compact host with no error line still shows it.
 */
export default function GroupedNumberInput({ value, onValueChange, grouped, onPasteError, onBlur, ...rest }: Props) {
  const [refused, setRefused] = useState<{ message: string; value: string } | null>(null);
  const input = useGroupedNumberInput({
    value,
    onValueChange,
    grouped,
    onPasteError: (message) => {
      setRefused(message ? { message, value } : null);
      onPasteError?.(message);
    },
    onBlur,
  });
  const invalid = refused !== null && refused.value === value;
  return (
    <input
      type="text"
      inputMode="decimal"
      autoComplete="off"
      spellCheck={false}
      {...rest}
      {...input}
      aria-invalid={invalid ? true : rest["aria-invalid"]}
      className={invalid ? `${rest.className ?? ""} !border-danger` : rest.className}
      title={invalid ? refused.message : rest.title}
    />
  );
}
