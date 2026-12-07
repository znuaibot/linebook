import { lazy, Suspense } from "react";
import { Toaster } from "@/components/Toaster";
import { usePath } from "@/lib/router";
import Index from "./pages/Index.tsx";
import NotFound from "./pages/NotFound.tsx";

const Auth = lazy(() => import("./pages/Auth.tsx"));

const App = () => {
  const path = usePath();
  return (
    <>
      <Toaster />
      <Suspense fallback={null}>
        {path === "/" ? <Index /> : path === "/auth" ? <Auth /> : <NotFound />}
      </Suspense>
    </>
  );
};

export default App;
