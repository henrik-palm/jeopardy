export default function AddPlayerForm({ id, value, onChange, onAdd }: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  onAdd: () => void;
}) {
  return (
    <form className="space-y-2" onSubmit={event => {
      event.preventDefault();
      if (value.trim()) onAdd();
    }}>
      <label htmlFor={id} className="block text-sm font-bold">Player name</label>
      <div className="flex gap-2">
        <input id={id} className="input-field min-h-12 min-w-0 flex-1 text-base" value={value}
          onChange={event => onChange(event.target.value)} />
        <button type="submit" disabled={!value.trim()} className="btn-primary min-h-12 shrink-0 rounded-lg px-3 text-sm disabled:opacity-50">
          Add player
        </button>
      </div>
    </form>
  );
}
