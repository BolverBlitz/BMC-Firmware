use crate::app::bmc_application::BmcApplication;
use crate::app::upgrade_worker::UBI_UPDATE;
use crate::authentication::authentication_service::require_admin;
use crate::streaming_data_service::StreamingDataService;
use actix_web::{error, post, web, HttpRequest, HttpResponse};
use std::future::Future;

#[post("/shutdown")]
pub(crate) async fn halt_bmc(
    request: HttpRequest,
    flash: web::Data<StreamingDataService>,
    bmc: web::Data<BmcApplication>,
) -> actix_web::Result<HttpResponse> {
    request_shutdown(&request, &flash, async {
        // An updater can still be writing UBI after a transfer was cancelled.
        let _guard = UBI_UPDATE
            .try_lock()
            .map_err(|_| error::ErrorConflict("Firmware update in progress"))?;
        bmc.shutdown().await.map_err(|e| {
            tracing::error!("BMC shutdown failed: {e:#}");
            error::ErrorInternalServerError("Could not shut down the BMC")
        })
    })
    .await
}

async fn request_shutdown(
    request: &HttpRequest,
    flash: &StreamingDataService,
    shutdown: impl Future<Output = actix_web::Result<()>>,
) -> actix_web::Result<HttpResponse> {
    require_admin(request, false)?;
    if !flash.try_shutdown(shutdown).await? {
        return Err(error::ErrorConflict("Transfer or shutdown in progress"));
    }
    Ok(HttpResponse::Accepted().finish())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::authentication::authentication_service::ApiPrincipal;
    use actix_web::{http::StatusCode, test, HttpMessage};

    #[test]
    async fn shutdown_requires_a_signed_in_administrator() {
        let flash = StreamingDataService::new();
        for (principal, status) in [
            (ApiPrincipal::LegacyLoopback, StatusCode::UNAUTHORIZED),
            (ApiPrincipal::User("ops".into()), StatusCode::FORBIDDEN),
        ] {
            let req = test::TestRequest::post().to_http_request();
            req.extensions_mut().insert(principal);
            let err = request_shutdown(&req, &flash, async { panic!("unexpected shutdown") })
                .await
                .unwrap_err();
            assert_eq!(err.as_response_error().status_code(), status);
        }
    }

    #[test]
    async fn administrator_can_retry_a_failed_halt_but_not_repeat_an_accepted_one() {
        let flash = StreamingDataService::new();
        let req = test::TestRequest::post().to_http_request();
        req.extensions_mut()
            .insert(ApiPrincipal::User("turing".into()));
        let failed = request_shutdown(&req, &flash, async {
            Err(error::ErrorInternalServerError("shutdown failed"))
        })
        .await
        .unwrap_err();
        assert_eq!(
            failed.as_response_error().status_code(),
            StatusCode::INTERNAL_SERVER_ERROR
        );
        let response = request_shutdown(&req, &flash, async { Ok(()) })
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::ACCEPTED);
        let repeated = request_shutdown(&req, &flash, async { panic!("duplicate shutdown") })
            .await
            .unwrap_err();
        assert_eq!(
            repeated.as_response_error().status_code(),
            StatusCode::CONFLICT
        );
    }
}
