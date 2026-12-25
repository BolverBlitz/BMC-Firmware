use crate::app::bmc_application::BmcApplication;
use crate::app::fan::{FanCurve, PwmFan};
use crate::authentication::authentication_service::require_admin;
use actix_web::{error, get, put, web, HttpRequest, HttpResponse};

pub(crate) fn routes(cfg: &mut web::ServiceConfig) {
    cfg.service(status).service(configure);
}

#[get("/fan")]
async fn status(bmc: web::Data<BmcApplication>) -> actix_web::Result<web::Json<Option<FanCurve>>> {
    bmc.fan_curve()
        .await
        .map(web::Json)
        .map_err(error::ErrorInternalServerError)
}

#[put("/fan")]
async fn configure(
    request: HttpRequest,
    bmc: web::Data<BmcApplication>,
    curve: web::Json<FanCurve>,
) -> actix_web::Result<HttpResponse> {
    require_admin(&request, false)?;
    let curve = curve.into_inner();
    curve.validate().map_err(error::ErrorBadRequest)?;
    let fan = PwmFan::detect()
        .await
        .ok_or_else(|| error::ErrorNotFound("PWM fan is unavailable"))?;
    bmc.set_fan_curve(fan, curve)
        .await
        .map_err(error::ErrorInternalServerError)?;
    Ok(HttpResponse::NoContent().finish())
}
