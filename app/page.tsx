import { getStudioUser } from './studio-auth';
import { canEditStudio } from '@/lib/studio-access';
import { accessKeySignInEnabled, googleSignInEnabled } from '@/lib/google-auth';
import Studio from './studio';

export const dynamic = 'force-dynamic';

export default async function Home({ searchParams }: { searchParams: Promise<{ login?: string }> }) {
  const user = await getStudioUser();
  if (canEditStudio(user)) return <Studio signOutPath="/auth/logout" signOutWithPost />;

  const google = googleSignInEnabled();
  const accessKey = accessKeySignInEnabled();

  const { login } = await searchParams;
  const unauthorized = !!user || (google && login === 'conta');
  const configured = google || accessKey;
  const title = unauthorized ? 'Acesso restrito' : 'Entre no Studio Editorial';
  const note = configured ? 'Use um acesso autorizado para entrar no painel.' : 'O administrador ainda precisa configurar o acesso deste painel.';

  return (
    <main className="studio-login">
      <section className="studio-login-card" aria-labelledby="studio-login-title">
        <div className="brand"><img src="/logo.svg" alt="Studio" /><span>EDITORIAL</span></div>
        <h1 id="studio-login-title">{title}</h1>
        <p>{note}</p>
        {google && login === 'falha' && <p role="alert">Tente novamente para entrar com o Google.</p>}
        {google && <a className="primary" href="/auth/google" target="_top">Entrar com o Google</a>}
        {accessKey && <form action="/auth/access-key" method="post" style={{ display: 'grid', gap: '0.75rem', marginTop: google ? '1rem' : 0 }}>
          <label htmlFor="studio-access-key">Chave de acesso</label>
          <input id="studio-access-key" name="key" type="password" autoComplete="current-password" maxLength={128} required />
          {login === 'chave' && <p role="alert">Confira a chave de acesso e tente novamente.</p>}
          <button className="primary" type="submit">Entrar</button>
        </form>}
      </section>
    </main>
  );
}
