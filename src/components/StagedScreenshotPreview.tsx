import React, { useEffect, useState } from 'react';
import { Image as ImageIcon, Maximize2, X } from 'lucide-react';
import type { User } from 'firebase/auth';

interface StagedScreenshotPreviewProps {
  stagingId: string;
  pdfName: string;
  currentUser: User | null;
  compact?: boolean;
}

export const StagedScreenshotPreview: React.FC<StagedScreenshotPreviewProps> = ({
  stagingId,
  pdfName,
  currentUser,
  compact = false,
}) => {
  const [imageUrl, setImageUrl] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [missing, setMissing] = useState<boolean>(false);
  const [zoomOpen, setZoomOpen] = useState<boolean>(false);

  useEffect(() => {
    if (!currentUser || !stagingId) return;
    let cancelled = false;
    let activeBlobUrl = '';

    setLoading(true);
    setMissing(false);
    setImageUrl('');

    currentUser
      .getIdToken()
      .then(token =>
        fetch(`/api/pdf-submissions/screenshot/${encodeURIComponent(stagingId)}`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      )
      .then(async res => {
        if (!res.ok) {
          if (!cancelled) setMissing(true);
          return;
        }
        const blob = await res.blob();
        if (cancelled) return;
        activeBlobUrl = URL.createObjectURL(blob);
        setImageUrl(activeBlobUrl);
      })
      .catch(() => {
        if (!cancelled) setMissing(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      if (activeBlobUrl) {
        URL.revokeObjectURL(activeBlobUrl);
      }
    };
  }, [currentUser, stagingId]);

  if (loading) {
    return (
      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-500 flex items-center gap-1.5">
        <ImageIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        <span>माथिको हेडिङ स्क्रिनशट लोड हुँदैछ...</span>
      </div>
    );
  }

  if (missing || !imageUrl) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-[11px] text-amber-800 flex items-center gap-1.5">
        <ImageIcon className="w-3.5 h-3.5 text-amber-600 shrink-0" />
        <span>माथिको हेडिङ स्क्रिनशट उपलब्ध छैन (पुरानो अपलोड वा फाइल हटेको)।</span>
      </div>
    );
  }

  return (
    <>
      <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <div className="font-bold text-indigo-950 flex items-center gap-1.5">
            <ImageIcon className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
            <span>PDF को माथिको हेडिङ स्क्रिनशट (प्रमाणीकरण)</span>
          </div>
          <button
            type="button"
            onClick={() => setZoomOpen(true)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-semibold text-[10px] cursor-pointer"
          >
            <Maximize2 className="w-3 h-3" />
            <span>ठूलो हेर्नुहोस्</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setZoomOpen(true)}
          className="block w-full rounded-lg overflow-hidden border border-slate-200 bg-white hover:border-indigo-400 transition-colors cursor-pointer text-left"
          title="क्लिक गरी पूरा साइजमा हेर्नुहोस्"
        >
          <img
            src={imageUrl}
            alt={`${pdfName} को माथिको हेडिङ स्क्रिनशट`}
            className={`w-full object-contain bg-slate-50 ${compact ? 'max-h-36' : 'max-h-56'}`}
          />
        </button>
      </div>

      {zoomOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setZoomOpen(false)}
        >
          <div
            className="relative max-w-4xl w-full bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            <div className="px-4 py-3 bg-slate-900 text-white flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-bold text-amber-300">
                  PDF को माथिको हेडिङ स्क्रिनशट
                </div>
                <div className="text-xs text-slate-300 truncate">{pdfName}</div>
              </div>
              <button
                type="button"
                onClick={() => setZoomOpen(false)}
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 cursor-pointer"
                aria-label="Close screenshot preview"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 bg-slate-100 max-h-[82vh] overflow-auto flex items-center justify-center">
              <img
                src={imageUrl}
                alt={`${pdfName} को माथिको हेडिङ स्क्रिनशट`}
                className="max-w-full max-h-[75vh] object-contain rounded-lg border border-slate-300 bg-white shadow-sm"
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
};
