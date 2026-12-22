//! Minimal libmpv binding. The DLL is loaded at run time, so the app builds
//! without it and can say clearly when it is missing.
use libloading::Library;
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::path::PathBuf;

type Handle = *mut c_void;

pub struct Mpv {
    ctx: Handle,
    set_property: unsafe extern "C" fn(Handle, *const c_char, *const c_char) -> c_int,
    get_property: unsafe extern "C" fn(Handle, *const c_char) -> *mut c_char,
    command: unsafe extern "C" fn(Handle, *const *const c_char) -> c_int,
    free: unsafe extern "C" fn(*mut c_void),
    error_string: unsafe extern "C" fn(c_int) -> *const c_char,
    terminate: unsafe extern "C" fn(Handle),
    _lib: Library,
}

// The libmpv client API is documented as safe to call from any thread.
unsafe impl Send for Mpv {}
unsafe impl Sync for Mpv {}

fn c(s: &str) -> Result<CString, String> {
    CString::new(s).map_err(|_| "text contains a zero byte".to_string())
}

fn dll_path() -> Result<PathBuf, String> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .ok_or("cannot find the app folder")?;
    [
        exe_dir.join("libmpv-2.dll"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("vendor/libmpv-2.dll"),
    ]
    .into_iter()
    .find(|p| p.is_file())
    .ok_or_else(|| "libmpv-2.dll is missing".to_string())
}

impl Mpv {
    pub fn new(options: &[(&str, &str)]) -> Result<Self, String> {
        unsafe {
            let lib = Library::new(dll_path()?).map_err(|e| e.to_string())?;
            macro_rules! sym {
                ($name:literal) => {
                    *lib.get($name).map_err(|e| e.to_string())?
                };
            }
            let create: unsafe extern "C" fn() -> Handle = sym!(b"mpv_create\0");
            let initialize: unsafe extern "C" fn(Handle) -> c_int = sym!(b"mpv_initialize\0");
            let set_option: unsafe extern "C" fn(Handle, *const c_char, *const c_char) -> c_int =
                sym!(b"mpv_set_option_string\0");
            let set_property = sym!(b"mpv_set_property_string\0");
            let get_property = sym!(b"mpv_get_property_string\0");
            let command = sym!(b"mpv_command\0");
            let free = sym!(b"mpv_free\0");
            let error_string = sym!(b"mpv_error_string\0");
            let terminate = sym!(b"mpv_terminate_destroy\0");

            let ctx = create();
            if ctx.is_null() {
                return Err("mpv could not start".into());
            }
            // From here on Drop cleans up if anything fails.
            let mpv = Mpv { ctx, set_property, get_property, command, free, error_string, terminate, _lib: lib };
            for (k, v) in options {
                mpv.check(set_option(ctx, c(k)?.as_ptr(), c(v)?.as_ptr()), k)?;
            }
            mpv.check(initialize(ctx), "initialize")?;
            Ok(mpv)
        }
    }

    fn check(&self, code: c_int, what: &str) -> Result<(), String> {
        if code >= 0 {
            return Ok(());
        }
        let msg = unsafe { CStr::from_ptr((self.error_string)(code)) }.to_string_lossy();
        Err(format!("mpv {what}: {msg}"))
    }

    pub fn set(&self, name: &str, value: &str) -> Result<(), String> {
        let (n, v) = (c(name)?, c(value)?);
        self.check(unsafe { (self.set_property)(self.ctx, n.as_ptr(), v.as_ptr()) }, name)
    }

    pub fn get(&self, name: &str) -> Option<String> {
        let n = c(name).ok()?;
        unsafe {
            let p = (self.get_property)(self.ctx, n.as_ptr());
            if p.is_null() {
                return None;
            }
            let s = CStr::from_ptr(p).to_string_lossy().into_owned();
            (self.free)(p.cast());
            Some(s)
        }
    }

    pub fn command(&self, args: &[&str]) -> Result<(), String> {
        let owned = args.iter().map(|a| c(a)).collect::<Result<Vec<_>, _>>()?;
        let mut ptrs: Vec<*const c_char> = owned.iter().map(|a| a.as_ptr()).collect();
        ptrs.push(std::ptr::null());
        self.check(unsafe { (self.command)(self.ctx, ptrs.as_ptr()) }, args[0])
    }
}

impl Drop for Mpv {
    fn drop(&mut self) {
        unsafe { (self.terminate)(self.ctx) }
    }
}
