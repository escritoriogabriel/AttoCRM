import "./globals.css"; import type { Metadata } from "next";
export const metadata:Metadata={title:"AttoCRM",description:"Central de atendimento e CRM local"}; export default function RootLayout({children}:{children:React.ReactNode}){return <html lang="pt-BR"><body>{children}</body></html>}
