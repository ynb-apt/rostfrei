//! Android: Der Schlüssel liegt verschlüsselt neben den Daten. Womit er verschlüsselt ist, gibt der Keystore
//! des Geräts nie heraus. Mit ihm spricht `LoginKey.kt`.

use std::sync::OnceLock;

use base64::prelude::{Engine as _, BASE64_STANDARD as BASE64};
use jni::objects::{GlobalRef, JByteArray, JClass, JString};
use jni::{JNIEnv, JavaVM};

use crate::{new_id, to_secret, Problem, Secret};

struct Kotlin {
    vm: JavaVM,
    class: GlobalRef,
}

static KOTLIN: OnceLock<Kotlin> = OnceLock::new();

/// Nennt die Klasse `LoginKey`. Ohne sie gibt es keine Schlüssel.
pub fn attach(vm: JavaVM, class: GlobalRef) {
    let _ = KOTLIN.set(Kotlin { vm, class });
}

pub async fn store(secret: &Secret, _ask: bool) -> Result<String, Problem> {
    let id = new_id()?;
    let wrapped = call(|env, class| {
        let (id, secret) = (env.new_string(&id)?, env.byte_array_from_slice(secret)?);
        let wrapped = env.call_static_method(class, "wrap", "(Ljava/lang/String;[B)[B", &[(&id).into(), (&secret).into()])?.l()?;
        env.convert_byte_array(JByteArray::from(wrapped))
    });
    Ok(format!("{id}:{}", BASE64.encode(wrapped?)))
}

pub async fn fetch(place: &str, _ask: bool) -> Result<Secret, Problem> {
    let (id, wrapped) = split(place).ok_or(Problem::Missing)?;
    let secret = call(|env, class| {
        let (id, wrapped) = (env.new_string(id)?, env.byte_array_from_slice(&wrapped)?);
        let secret = env.call_static_method(class, "unwrap", "(Ljava/lang/String;[B)[B", &[(&id).into(), (&wrapped).into()])?.l()?;
        if secret.is_null() {
            return Ok(None);
        }
        env.convert_byte_array(JByteArray::from(secret)).map(Some)
    });
    to_secret(&secret?.ok_or(Problem::Missing)?)
}

pub async fn forget(place: &str) {
    let Some((id, _)) = split(place) else { return };
    let done = call(|env, class| {
        let id = env.new_string(id)?;
        env.call_static_method(class, "forget", "(Ljava/lang/String;)V", &[(&id).into()]).map(|_| ())
    });
    if let Err(e) = done {
        log::info!("Schlüssel nicht gelöscht: {e:?}");
    }
}

fn split(place: &str) -> Option<(&str, Vec<u8>)> {
    let (id, wrapped) = place.split_once(':')?;
    Some((id, BASE64.decode(wrapped).ok()?))
}

fn call<R>(f: impl FnOnce(&mut JNIEnv, &JClass) -> jni::errors::Result<R>) -> Result<R, Problem> {
    let kotlin = KOTLIN.get().ok_or(Problem::Unsupported)?;
    let mut env = kotlin.vm.attach_current_thread().map_err(|e| Problem::Failed(e.to_string()))?;
    let class: &JClass = kotlin.class.as_obj().into();
    let result = f(&mut env, class);
    let thrown = thrown(&mut env);
    result.map_err(|e| Problem::Failed(thrown.unwrap_or_else(|| e.to_string())))
}

/// Text der Ausnahme aus Kotlin; danach ist sie erledigt.
fn thrown(env: &mut JNIEnv) -> Option<String> {
    if !env.exception_check().ok()? {
        return None;
    }
    let thrown = env.exception_occurred().ok()?;
    env.exception_clear().ok()?;
    let text = env.call_method(&thrown, "toString", "()Ljava/lang/String;", &[]).and_then(|v| v.l()).ok()?;
    env.get_string(&JString::from(text)).ok().map(Into::into)
}
