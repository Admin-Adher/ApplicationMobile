import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import { onUniqueDeployment, webPreviewOrigin } from '../../lib/web-preview-origin';

export default async function WebLayout({ children }: { children: ReactNode }) {
  const preview = webPreviewOrigin(process.env);
  // Keep the normal production path static. Only the exact preview deployment
  // needs a host check, and only its branch alias can read the private media.
  if (!preview || !onUniqueDeployment(await headers(), preview.deployment)) return children;

  return (
    <main lang="fr" style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center',
      background: '#f3f6fb', color: '#101d35', fontFamily: 'system-ui, sans-serif' }}>
      <section style={{ width: 'min(28rem, 90vw)', boxSizing: 'border-box', padding: 'clamp(20px, 5vw, 36px)',
        background: '#fff', borderRadius: 18, border: '1px solid #dfe6f0' }}>
        <strong style={{ color: '#0647df' }}>BuildTrack</strong>
        <h1 style={{ fontSize: '1.5rem', letterSpacing: '-0.03em' }}>Accéder aux plans et aux photos</h1>
        <p style={{ lineHeight: 1.55, color: '#445471' }}>
          Ces fichiers sont accessibles depuis l’aperçu protégé de la branche.
          Il peut afficher une version plus récente et demander une nouvelle connexion.
        </p>
        <a href={preview.href} referrerPolicy="no-referrer" rel="noopener noreferrer"
          style={{ display: 'block', marginTop: 24, padding: '14px 16px', background: '#0647df',
            color: '#fff', borderRadius: 10, textAlign: 'center', textDecoration: 'none', fontWeight: 600 }}>
          Ouvrir l’aperçu protégé
        </a>
      </section>
    </main>
  );
}
