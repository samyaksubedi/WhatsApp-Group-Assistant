"use client";
import { createContext, useContext } from "react";
export type Me = { email: string; role: "owner" | "viewer" };
export const MeContext = createContext<Me | null>(null);
export const useOwner = () => useContext(MeContext)?.role === "owner";
