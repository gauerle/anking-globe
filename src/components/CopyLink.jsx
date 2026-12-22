import React, { useEffect, useState } from 'react';

function CopyLink({ url, label = 'Copy link' }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // Some browsers refuse; the link can still be copied by hand
      window.prompt('Copy this link:', url);
    }
  };

  return (
    <button type="button" className="text-button copy-link" onClick={copy} aria-live="polite">
      {copied ? 'Link copied' : label}
    </button>
  );
}

export default CopyLink;
