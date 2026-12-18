import { SearchX } from 'lucide-react';
import { Link } from 'react-router';

export function NotFound() {
  return (
    <div className="p-8">
      <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Page not found</h1>
      <div className="mt-6 flex items-center gap-3 rounded-lg border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-500">
        <SearchX className="size-5 text-slate-400" />
        This page does not exist.{' '}
        <Link to="/dashboard" className="text-brand-700 hover:underline">
          Go to the dashboard
        </Link>
      </div>
    </div>
  );
}
