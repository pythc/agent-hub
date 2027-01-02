import { useInterfacePreferences } from '../live/interfacePreferences';
import { BlobMascot, MASCOT_SKIN_OPTIONS, type MascotVariant } from './BlobMascot';

interface RoppoPaletteProps {
  variant: MascotVariant;
  onChange: (next: MascotVariant) => void;
  compact?: boolean;
  disabled?: boolean;
}

export function RoppoPalette({ variant, onChange, compact, disabled }: RoppoPaletteProps) {
  const english = useInterfacePreferences().language === 'en';
  const label = english ? 'Color' : '颜色';
  const current = MASCOT_SKIN_OPTIONS.find(option => option.variant === variant);
  return (
    <div className="roppo-palette" data-compact={compact || undefined}>
      {!compact && <div className="roppo-palette-heading">
        <span>{label}</span>
        <span>{english ? current?.english : current?.label}</span>
      </div>}
      <div className="roppo-swatches" role="group" aria-label={compact ? (english ? 'Default appearance' : '默认形象') : label}>
        {MASCOT_SKIN_OPTIONS.map(option => {
          const name = english ? option.english : option.label;
          return <button key={option.variant} type="button" title={name} aria-label={name}
            aria-pressed={option.variant === variant} disabled={disabled}
            onClick={() => onChange(option.variant)}>
            <BlobMascot variant={option.variant} state="idle" size={compact ? 31 : 38}
              interactive={false} animated={false} />
          </button>;
        })}
      </div>
    </div>
  );
}
