import type { Metadata } from 'next';
import './globals.css';
export const metadata:Metadata={title:'Studio Editorial',description:'Planejamento, revisão e publicação de conteúdo.',icons:{icon:'/favicon.svg'}};
export default function RootLayout({children}:{children:React.ReactNode}){return <html lang="pt-BR"><body>{children}</body></html>;}
