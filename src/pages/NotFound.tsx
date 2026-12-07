const NotFound = () => (
  <div className="flex min-h-screen items-center justify-center bg-muted">
    <div className="text-center">
      <h1 className="mb-4 text-4xl font-bold">404</h1>
      <p className="mb-4 text-xl text-muted-foreground">页面不存在</p>
      <a href="#/" className="text-primary underline hover:text-primary/90">返回首页</a>
    </div>
  </div>
);

export default NotFound;
