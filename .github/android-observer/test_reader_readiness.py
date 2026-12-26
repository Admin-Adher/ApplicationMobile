"""Synthetic Android accessibility snapshots. Do not send an AI request."""
import unittest
from device_reader import UI, Sheet, PKG, OPEN, EXPLORE, EXPLAIN, COMPARE, joined

sheet=Sheet('A','A','Floor','',2)

def view(ai=False,explore=True,extra='',compare=False,sub='A'):
    fields=[(OPEN,False,True),('Fermer',True,True),(joined('Site',sub,'Floor'),False,True),
            ('Page 1',False,True),(EXPLAIN,True,ai),(EXPLORE,True,explore)]
    if extra:fields.append((extra,True,True))
    if compare:fields.extend([('Éléments · 7 · Page 1',False,True),(COMPARE,True,True)])
    xml='<hierarchy>'
    for title,click,enabled in fields:
        xml+=f'<node package="{PKG}" clickable="{str(click).lower()}" enabled="{str(enabled).lower()}" text="{title}" bounds="[0,0][150,100]"/>'
    return UI(xml+'</hierarchy>')

class Readiness(unittest.TestCase):
    def test_remote_ai_is_independent(self):
        for ai in (False,True):
            self.assertTrue(view(ai=ai).can_open(sheet,'Site'))
            self.assertFalse(view(ai=ai).explored(sheet,'Site'))
            self.assertTrue(view(ai=ai,compare=True).explored(sheet,'Site'))

    def test_preview_error_other_selection_and_disabled_explorer_never_pass(self):
        for args in ({'extra':'Aperçu local disponible.'},{'extra':'Réessayer'},
                     {'extra':'Le serveur met du temps à répondre.'},{'sub':'B'},{'explore':False}):
            self.assertFalse(view(ai=True,**args).can_open(sheet,'Site'))

    def test_incomplete_index_or_expired_session(self):
        for extra in ('Ajouter','Réessayer','Aperçu local'):
            ui=view(compare=True,extra=extra)
            if extra=='Ajouter':
                ui.one(extra,True).enabled=False
            self.assertFalse(ui.explored(sheet,'Site'))

if __name__ == '__main__':
    unittest.main()
