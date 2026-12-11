import type { InputHTMLAttributes } from "react";
import { useGroupedNumberInput } from "../../hooks/useGroupedNumberInput";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> & {
  value: string;
  onValueChange: (value: string) => void;
  grouped: boolean;
  onPasteError?: (message: string | null) => void;
};

/** The one number text box (#3018); see `useGroupedNumberInput`. */
export default function GroupedNumberInput({ value, onValueChange, grouped, onPasteError, onBlur, ...rest }: Props) {
  const input = useGroupedNumberInput({ value, onValueChange, grouped, onPasteError, onBlur });
  return <input type="text" inputMode="decimal" autoComplete="off" spellCheck={false} {...rest} {...input} />;
}
