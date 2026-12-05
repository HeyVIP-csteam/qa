import { Construction } from 'lucide-react';

export function Placeholder({ title, milestone }: { title: string; milestone: number }) {
  return (
    <div className="p-8">
      <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      <div className="mt-6 flex items-center gap-3 rounded-lg border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-500">
        <Construction className="size-5 text-slate-400" />
        This module is built in milestone {milestone}.
      </div>
    </div>
  );
}
