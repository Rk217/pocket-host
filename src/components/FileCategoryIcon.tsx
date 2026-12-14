import { Archive, File, FileText, Image, Music, Video } from 'lucide-react';
import type { FileCategory } from '../types/transfer';

export function FileCategoryIcon({ category, className = 'w-5 h-5' }: { category: FileCategory; className?: string }) {
  switch (category) {
    case 'photo':
      return <Image className={`${className} text-blue-600 dark:text-blue-400`} />;
    case 'video':
      return <Video className={`${className} text-indigo-600 dark:text-indigo-400`} />;
    case 'audio':
      return <Music className={`${className} text-emerald-600 dark:text-emerald-400`} />;
    case 'document':
      return <FileText className={`${className} text-amber-600 dark:text-amber-400`} />;
    case 'archive':
      return <Archive className={`${className} text-slate-600 dark:text-slate-400`} />;
    default:
      return <File className={`${className} text-slate-500 dark:text-slate-400`} />;
  }
}
