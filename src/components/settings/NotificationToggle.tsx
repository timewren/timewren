import { useId } from "react";
import { SWITCH_PEER_TRACK } from "@/components/ui/switch-styles";

export function NotificationToggle({
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="flex-1">
        <p
          id={`${id}-label`}
          className="font-medium text-gray-900 dark:text-white"
        >
          {label}
        </p>
        {description && (
          <p
            id={`${id}-description`}
            className="text-sm text-gray-600 dark:text-gray-400"
          >
            {description}
          </p>
        )}
      </div>
      <label className="relative inline-flex cursor-pointer items-center">
        <input
          type="checkbox"
          aria-labelledby={`${id}-label`}
          aria-describedby={description ? `${id}-description` : undefined}
          className="peer sr-only"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          disabled={disabled}
        />
        <div className={SWITCH_PEER_TRACK} />
      </label>
    </div>
  );
}
