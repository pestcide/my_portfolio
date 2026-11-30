import { lazy, Suspense } from "react";
import { BrowserRouter as Router, Routes, Route } from "react-router-dom";
import Photos from "./pages/Photos";
import Login from "./pages/login";
import Blogs from "./pages/Blogs";
import BlogPost from "./pages/BlogPost";
import { PRIVATE_PHOTOS_PATH } from "./lib/photo-routes";

const Admin = lazy(() => import("./pages/admin"));
const Editor = lazy(() => import("./pages/Editor"));

function AdminLoading() {
  return <main className="p-8 text-center" role="status">正在加载后台…</main>;
}

export default function App() {
  return (
    <Router>
      <Suspense fallback={<AdminLoading />}>
        <Routes>
          <Route path="/" element={<Blogs />} />
          <Route path="/photos" element={<Photos key="public" />} />
          <Route path={PRIVATE_PHOTOS_PATH} element={<Photos key="private" privateGallery />} />
          <Route path="/login" element={<Login />} />
          <Route path="/admin" element={<Admin />} />
          <Route path="/editor" element={<Editor />} />
          <Route path="/blog" element={<BlogPost />} />
        </Routes>
      </Suspense>
    </Router>
  );
}
