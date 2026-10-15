"use client"; import { useQuery } from "@tanstack/react-query"; import { api } from "@/lib/api"; import { ReactNode } from "react";
export function Page({title,description,children}:{title:string;description:string;children:ReactNode}){return <><header className="mb-7"><h1 className="text-2xl font-semibold tracking-tight">{title}</h1><p className="muted mt-1">{description}</p></header>{children}</>}
export function Loading({children}:{children:ReactNode}){return <div className="card text-sm text-slate-500">{children}</div>}
export function useApi<T>(key:string,path:string){return useQuery({queryKey:[key],queryFn:()=>api<T>(path)})}
