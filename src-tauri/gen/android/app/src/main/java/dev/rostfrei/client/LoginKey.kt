package dev.rostfrei.client

import android.os.SystemClock
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Log
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.ProviderException
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.spec.GCMParameterSpec

/**
 * Verschlüsselt den Schlüssel zu den gespeicherten Anmeldungen mit einem zweiten, den der Android
 * Keystore verwahrt und nie herausgibt, auch Rostfrei nicht.
 *
 * Nur für den Rust-Teil (crates/rostfrei-vault/src/android.rs), auf beliebigen Threads.
 */
object LoginKey {
  private const val STORE = "AndroidKeyStore"
  private const val CIPHER = "AES/GCM/NoPadding"
  private const val IV_BYTES = 12
  private const val TAG_BITS = 128
  /** Vor jedem weiteren Versuch: Der Keystore ist ein eigener Dienst und manchmal kurz überlastet. */
  private val PAUSES_MS = longArrayOf(100, 400)

  /** Legt unter `id` einen neuen Schlüssel an; Ergebnis: Startwert und verschlüsseltes `secret`. */
  @JvmStatic
  fun wrap(id: String, secret: ByteArray): ByteArray = patiently {
    val spec = KeyGenParameterSpec.Builder(id, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .build()
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).apply { init(spec) }
    val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, generator.generateKey()) }
    cipher.iv + cipher.doFinal(secret)
  }

  /** `null`: Den Schlüssel dazu gibt es nicht mehr. */
  @JvmStatic
  fun unwrap(id: String, data: ByteArray): ByteArray? {
    if (data.size <= IV_BYTES) return null
    return try {
      patiently {
        store().getKey(id, null)?.let { key ->
          val cipher = Cipher.getInstance(CIPHER)
          cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, data, 0, IV_BYTES))
          cipher.doFinal(data, IV_BYTES, data.size - IV_BYTES)
        }
      }
    } catch (e: AEADBadTagException) {
      null
    } catch (e: KeyPermanentlyInvalidatedException) {
      null
    }
  }

  @JvmStatic
  fun forget(id: String) = patiently { store().deleteEntry(id) }

  private fun store(): KeyStore = KeyStore.getInstance(STORE).apply { load(null) }

  private fun <T> patiently(work: () -> T): T {
    for (pause in PAUSES_MS) {
      try {
        return work()
      } catch (e: GeneralSecurityException) {
        if (e is AEADBadTagException || e is KeyPermanentlyInvalidatedException) throw e
        Log.w("Rostfrei", "Keystore: $e")
      } catch (e: ProviderException) {
        Log.w("Rostfrei", "Keystore: $e")
      }
      SystemClock.sleep(pause)
    }
    return work()
  }
}
