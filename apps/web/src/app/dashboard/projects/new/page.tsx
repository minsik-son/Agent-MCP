import type { Metadata } from "next";
import { ProjectForm } from "./project-form";

export const metadata: Metadata = { title: "New project" };

export default function NewProjectPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold">New project</h1>
      <p className="mt-2 text-sm text-stone-600">One project is one API that agents can reach through Agent Gate.</p>
      <ProjectForm />
    </>
  );
}
