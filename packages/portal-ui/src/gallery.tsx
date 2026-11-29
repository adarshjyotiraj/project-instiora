import {
  galleryAlbumSchema, galleryImageMaxBytes, galleryImageTypes, galleryUploadSchema,
  type AcademicPage, type AuthUser, type GalleryAlbum, type GalleryPhoto, type GalleryUploadForm,
} from "@instiora/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, Expand, Images, Image as ImageIcon } from "lucide-react";
import { useRef, useState } from "react";
import { LoadState, PageHeading, Pagination } from "./academic-ui";
import { academicRequest, ApiError, errorMessage, type ApiRequestOptions } from "./auth-api";
import { Button, EmptyState, ErrorNotice, InputField, StatusNotice } from "./controls";
import { PortalDialog } from "./primitives";
import type { PortalPage, PortalPageProps } from "./workspace";

const galleryKey = (user: AuthUser, ...scope: (string | number)[]) => ["portal", user.id, "gallery", ...scope];
const galleryRequest = <T,>(user: AuthUser, path: string, options?: ApiRequestOptions) =>
  academicRequest<T>(user, `/api/v1/campus/gallery/${path}`, options);

function AlbumEditor({ user, album, onSaved, onCancel }: {
  user: AuthUser; album?: GalleryAlbum; onSaved: (saved: GalleryAlbum) => void; onCancel: () => void;
}) {
  const client = useQueryClient();
  const [validation, setValidation] = useState("");
  const write = useMutation({
    mutationFn: (body: Omit<GalleryAlbum, "id" | "revision">) => album
      ? galleryRequest<GalleryAlbum>(user, `albums/${album.id}`, { method: "PATCH", body: { ...body, revision: album.revision } })
      : galleryRequest<GalleryAlbum>(user, "albums", { method: "POST", body }),
    onSuccess: async (result) => {
      await client.invalidateQueries({ queryKey: galleryKey(user, "albums") });
      onSaved(result);
    },
  });
  return (
    <form className="academic-card grid gap-4" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const result = galleryAlbumSchema.safeParse({
        title: form.get("title"), description: form.get("description"), published: form.has("published"),
      });
      if (!result.success) { setValidation(result.error.issues[0]?.message ?? "Enter the album details."); return; }
      setValidation("");
      write.mutate(result.data);
    }}>
      <h2 className="text-xl font-semibold">{album ? "Edit album" : "New album"}</h2>
      {(validation || write.error) && <ErrorNotice>{validation || errorMessage(write.error, "Could not save the album.")}</ErrorNotice>}
      <InputField label="Album title" name="title" required maxLength={120} defaultValue={album?.title} disabled={write.isPending} />
      <label className="grid gap-1 text-sm font-medium">
        Description
        <textarea className="academic-input min-h-20" name="description" maxLength={1_000} defaultValue={album?.description} disabled={write.isPending} />
      </label>
      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" name="published" defaultChecked={album?.published} disabled={write.isPending} /> Published
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={write.isPending}>{write.isPending ? "Saving…" : "Save album"}</Button>
        <Button variant="outline" disabled={write.isPending} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function ImagePreview({ user, albumId, photo }: { user: AuthUser; albumId: string; photo: GalleryPhoto }) {
  const [broken, setBroken] = useState(false);
  const [loaded, setLoaded] = useState<string>();
  const image = useQuery({
    queryKey: galleryKey(user, "image", albumId, photo.id),
    queryFn: ({ signal }) => galleryRequest<{ url: string }>(user, `albums/${albumId}/photos/${photo.id}/image`, { signal }),
  });
  const url = image.data?.url;
  async function retry() {
    await image.refetch();
    setBroken(false);
    setLoaded(undefined);
  }
  const failure = Boolean(image.error || broken);
  const errorNotice = (
    <ErrorNotice>
      <p>Could not load the photo.</p>
      <Button variant="outline" className="mt-2" disabled={image.isFetching} onClick={() => void retry()}>
        {image.isFetching ? "Retrying…" : "Retry photo"}
      </Button>
    </ErrorNotice>
  );
  const preview = failure ? errorNotice : (
    <div className="relative grid aspect-[4/3] overflow-hidden rounded-control bg-muted">
      {(!url || url !== loaded) && <p className="absolute inset-0 grid place-items-center text-sm text-muted-foreground" role="status">Loading photo…</p>}
      {url && <img src={url} alt={photo.alt} referrerPolicy="no-referrer" className="relative size-full object-contain"
        onLoad={() => setLoaded(url)} onError={() => setBroken(true)} />}
    </div>
  );
  if (user.role !== "student") return preview;
  return <div className="student-gallery-preview">
    {preview}
    <PortalDialog title={photo.alt} trigger={
      <button type="button" className="student-gallery-open" hidden={failure || !url || url !== loaded}
        aria-label={`View photo ${photo.alt}`}><span><Expand aria-hidden="true" /></span></button>
    }>
      <div className="student-gallery-lightbox">
        {failure ? errorNotice : url && <img src={url} alt={photo.alt} referrerPolicy="no-referrer" onError={() => setBroken(true)} />}
      </div>
    </PortalDialog>
  </div>;
}

function PhotoUploader({ user, album, onSaved }: { user: AuthUser; album: GalleryAlbum; onSaved: () => void }) {
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const activeUpload = useRef<{ form: GalleryUploadForm; file: File; alt: string; started: number; uploaded: boolean } | undefined>(undefined);
  const path = `albums/${album.id}/photos`;
  const upload = useMutation({
    mutationFn: async ({ file, alt }: { file: File; alt: string }) => {
      const input = galleryUploadSchema.safeParse({ alt, contentType: file.type, bytes: file.size });
      if (!input.success) throw new Error(`Choose a JPEG, PNG, or WebP image up to ${galleryImageMaxBytes / 1024 / 1024} MiB and describe it.`);
      let state = activeUpload.current;
      if (!state || state.file !== file || state.alt !== input.data.alt || (!state.uploaded && Date.now() - state.started >= 540_000)) {
        state = { form: await galleryRequest<GalleryUploadForm>(user, path, { method: "POST", body: input.data }),
          file, alt: input.data.alt, started: Date.now(), uploaded: false };
        activeUpload.current = state;
      }
      if (!state.uploaded) {
        const data = new FormData();
        for (const [name, value] of Object.entries(state.form.fields)) data.append(name, value);
        data.append("file", file);
        const response = await fetch(state.form.url, { method: "POST", credentials: "omit", body: data });
        if (!response.ok) throw new Error("Storage could not accept the photo. Try again.");
        state.uploaded = true;
      }
      await galleryRequest<GalleryPhoto>(user, `${path}/${state.form.uploadId}/complete`, { method: "POST" });
    },
    onSuccess: () => {
      form.current?.reset();
      activeUpload.current = undefined;
      onSaved();
    },
    onError: (failure) => {
      if (failure instanceof ApiError && ["UPLOAD_EXPIRED", "INVALID_GALLERY_IMAGE"].includes(failure.details?.code ?? "")) {
        activeUpload.current = undefined;
      }
      setError(errorMessage(failure, failure instanceof Error ? failure.message : "Could not upload the photo."));
    },
  });
  return (
    <form ref={form} className="academic-card grid gap-4" onSubmit={(event) => {
      event.preventDefault();
      const alt = new FormData(event.currentTarget).get("alt");
      const fileField = event.currentTarget.elements.namedItem("photo");
      const file = fileField instanceof HTMLInputElement ? fileField.files?.[0] : undefined;
      if (!file || typeof alt !== "string") { setError("Choose an image and describe it."); return; }
      setError("");
      upload.mutate({ file, alt });
    }}>
      <h3 className="font-semibold">Add photo</h3>
      {error && <ErrorNotice>{error}</ErrorNotice>}
      <InputField label="Photo file" type="file" name="photo" accept={galleryImageTypes.join(",")} required disabled={upload.isPending} />
      <InputField label="Photo description (alt text)" name="alt" required maxLength={240} disabled={upload.isPending} />
      <Button type="submit" className="justify-self-start" disabled={upload.isPending}>{upload.isPending ? "Uploading…" : "Upload photo"}</Button>
    </form>
  );
}

function AlbumPhotos({ user, album, onEdit, onBack }: { user: AuthUser; album: GalleryAlbum; onEdit: () => void; onBack: () => void }) {
  const admin = user.role === "admin";
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [confirm, setConfirm] = useState<string>();
  const [notice, setNotice] = useState("");
  const path = `albums/${album.id}/photos`;
  const queryKey = galleryKey(user, "photos", album.id);
  const photos = useQuery({ queryKey: [...queryKey, page], queryFn: ({ signal }) =>
    galleryRequest<AcademicPage<GalleryPhoto>>(user, `${path}?page=${page}&limit=12`, { signal }) });
  const remove = useMutation({
    mutationFn: (id: string) => galleryRequest<void>(user, `${path}/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      if (photos.data?.items.length === 1 && page > 1) setPage(page - 1);
      await client.invalidateQueries({ queryKey });
      setConfirm(undefined);
      setNotice("Photo removed.");
    },
  });
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={onBack}>{user.role === "student" && <ArrowLeft className="size-4" aria-hidden="true" />}All albums</Button>
        {admin && <Button variant="outline" onClick={onEdit}>Edit album</Button>}
      </div>
      <header>
        <h2 className="break-words text-xl font-semibold">{album.title}</h2>
        {album.description && <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{album.description}</p>}
        {admin && <p className="mt-1 text-sm text-muted-foreground">{album.published ? "Published" : "Draft"}</p>}
      </header>
      {admin && <PhotoUploader user={user} album={album} onSaved={() => {
        setNotice("Photo uploaded.");
        setPage(1);
        void client.invalidateQueries({ queryKey });
      }} />}
      {notice && <StatusNotice>{notice}</StatusNotice>}
      {remove.error && <ErrorNotice>{errorMessage(remove.error, "Could not remove the photo.")}</ErrorNotice>}
      <LoadState busy={photos.isPending} error={photos.error} onRetry={() => void photos.refetch()} label="album photos" />
      {photos.data?.items.length === 0 && <EmptyState icon={ImageIcon}>There are no photos in this album.</EmptyState>}
      {Boolean(photos.data?.items.length) && <ul className={user.role === "student" ? "student-gallery-grid" : "academic-grid"} aria-label="Album photos">
        {photos.data?.items.map((photo) => <li key={photo.id} className={user.role === "student" ? "student-photo-card" : "academic-card grid gap-2"}>
          <ImagePreview user={user} albumId={album.id} photo={photo} />
          {admin && (confirm === photo.id ? <div className="flex flex-wrap gap-2">
            <Button disabled={remove.isPending} onClick={() => remove.mutate(photo.id)}>{remove.isPending ? "Removing…" : "Confirm removal"}</Button>
            <Button variant="outline" disabled={remove.isPending} onClick={() => { setConfirm(undefined); remove.reset(); }}>Cancel</Button>
          </div> : <Button variant="outline" disabled={remove.isPending} onClick={() => { remove.reset(); setConfirm(photo.id); }}>
            Remove photo<span className="sr-only"> {photo.alt}</span>
          </Button>)}
        </li>)}
      </ul>}
      {photos.data && <Pagination result={photos.data} onPage={setPage} label="album photos" />}
    </div>
  );
}

function GalleryPage({ user }: PortalPageProps) {
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<GalleryAlbum>();
  const [editing, setEditing] = useState(false);
  const albums = useQuery({ queryKey: galleryKey(user, "albums", page), queryFn: ({ signal }) =>
    galleryRequest<AcademicPage<GalleryAlbum>>(user, `albums?page=${page}&limit=12`, { signal }) });
  const isDisabled = albums.error instanceof ApiError && albums.error.details?.code === "CAMPUS_MODULE_DISABLED";
  return (
    <section className="academic-page">
      <PageHeading title="Gallery" action={user.role === "admin" && albums.data && !selected && !editing
        ? <Button onClick={() => setEditing(true)}>New album</Button> : undefined} />
      {isDisabled ? <EmptyState icon={Images}>The gallery is currently unavailable.</EmptyState> : <>
        {editing ? <AlbumEditor user={user} album={selected} onCancel={() => setEditing(false)} onSaved={(album) => {
          setSelected(album); setEditing(false);
        }} /> : selected ? <AlbumPhotos key={selected.id} user={user} album={selected}
          onEdit={() => setEditing(true)} onBack={() => setSelected(undefined)} /> : <>
          <LoadState busy={albums.isPending} error={albums.error} onRetry={() => void albums.refetch()} label="gallery albums" />
          {albums.data?.items.length === 0 && <EmptyState icon={Images}>There are no albums to show.</EmptyState>}
          {Boolean(albums.data?.items.length) && <ul className={user.role === "student" ? "student-gallery-grid" : "academic-grid"} aria-label="Gallery albums">
            {albums.data?.items.map((album) => <li key={album.id} className={user.role === "student" ? "academic-card student-album" : "academic-card grid gap-2"}>
              {user.role === "student" && <div className="student-album-cover" aria-hidden="true"><span><ImageIcon /></span></div>}
              <h2 className="break-words font-semibold">{album.title}</h2>
              {album.description && <p className="line-clamp-3 break-words text-sm text-muted-foreground">{album.description}</p>}
              {user.role === "admin" && <p className="text-sm text-muted-foreground">{album.published ? "Published" : "Draft"}</p>}
              <Button variant="outline" className="justify-self-start" onClick={() => setSelected(album)}>
                View album<span className="sr-only"> {album.title}</span>
                {user.role === "student" && <ChevronRight className="size-4" aria-hidden="true" />}
              </Button>
            </li>)}
          </ul>}
          {albums.data && <Pagination result={albums.data} onPage={setPage} label="gallery albums" />}
        </>}
      </>}
    </section>
  );
}

export const galleryPage: PortalPage = {
  path: "gallery", label: "Gallery", icon: Images, Component: GalleryPage, module: "gallery",
};
