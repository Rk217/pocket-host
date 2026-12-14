import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface QRCodeCardProps {
  value: string;
  size?: number;
}

export function QRCodeCard({ value, size = 168 }: QRCodeCardProps) {
  const [svgMarkup, setSvgMarkup] = useState<string>('');

  useEffect(() => {
    let active = true;
    if (!value) {
      setSvgMarkup('');
      return;
    }
    QRCode.toDataURL(value, {
      width: size * 2,
      margin: 2,
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
      errorCorrectionLevel: 'M',
    })
      .then((dataUrl) => {
        if (active) setSvgMarkup(dataUrl);
      })
      .catch(() => {
        if (active) setSvgMarkup('');
      });

    return () => {
      active = false;
    };
  }, [value, size]);

  if (!svgMarkup) {
    return (
      <div
        style={{ width: size, height: size }}
        className="rounded-2xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-xs text-slate-500"
      >
        Generating QR…
      </div>
    );
  }

  return (
    <div className="inline-flex p-2.5 rounded-2xl bg-white border border-slate-200 dark:border-slate-700">
      <img
        src={svgMarkup}
        alt="Scan QR code to connect to host server"
        width={size}
        height={size}
        className="rounded-lg block"
      />
    </div>
  );
}
