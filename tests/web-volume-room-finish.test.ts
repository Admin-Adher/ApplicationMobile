import {describe,expect,it} from 'vitest';
import {roomFinish} from '../vercel-app/app/web/plan-reserve-workspace/volume-room-finish';

describe('Room finishes from explicit room uses',()=>{
  it('recognises sanitary rooms, numbered abbreviations and accessible showers',()=>{
    for(const text of ['S.S PRINCIPAL','S. S. 81-09','S.S. mujeres','Baño de niños','inodoro',
      'Ducha externa','Cuarto de baño','Servicio sanitario accesible','Tocador','Water closet','Bathroom',
      'shower room','Toilet','W.C. PMR','WC','Salle d’eau','Salle de bains','Douche','S.D.B.']){
      expect(roomFinish(text)).toBe('bath');
    }
  });

  it('keeps the room use through punctuation, accents, case and plan identifiers',()=>{
    for(const text of ['Chambre n° 4','CHAMBRE PARENTALE','chambre d’amis','master bedroom',
      'Dormitorio principal','Habitación #88 king','habitación queen-queen','recámara']){
      expect(roomFinish(text)).toBe('bedroom');
    }
    for(const text of ['salón','  Sala    principal  ','sala de estar','Salon','Séjour','Living room']){
      expect(roomFinish(text)).toBe('living');
    }
    for(const text of ['cocineta','Cocina abierta','Cuisine','Kitchenette','Staff kitchen']){
      expect(roomFinish(text)).toBe('kitchen');
    }
    for(const text of ['Laverie','Buanderie','Laundry room','lavandería','MEP y lavandería']){
      expect(roomFinish(text)).toBe('laundry');
    }
    for(const text of ['Dressing','placard','walk-in closet','Guardarropa','CLOSET PRINCIPAL']){
      expect(roomFinish(text)).toBe('closet');
    }
    for(const text of ['Terrasse','TERRAZA','TERRACE','balcón']){
      expect(roomFinish(text)).toBe('terrace');
    }
  });

  it('does not infer a bedroom, salon or closet from an unrelated use',()=>{
    for(const text of ['Cuarto de flores','cuarto eléctrico','Cuarto de limpieza',
      'Chambre froide','Chambre de tirage','cold room','Cámara frigorífica',
      'Sala de reuniones','Sala de espera','Sala de tratamiento','salle de réunion',
      'salon de coiffure','Área de servicio salón','Closet de limpieza','vestidor',
      'Kitchen equipment store','Local cuisine','WC extract','SS','Lavado','Lavado de contenedores']){
      expect(roomFinish(text)).toBeUndefined();
    }
  });

  it('keeps unknown, mixed, service and circulation areas neutral',()=>{
    for(const text of ['','  ','#745','Suite','Principal','MEP','Hall','pasillo','S.S. / corredor',
      'Chambre + douche','Kitchen / living room','TERRAZA / piscina','Dressing et salle de bains',
      'Closet - bedroom','Rangement buanderie','Acceso a cocina','Bureau cuisine','Jardín',
      'Terrace access','Dining room','Laundry chute','Bedroom corridor']){
      expect(roomFinish(text)).toBeUndefined();
    }
  });
});
