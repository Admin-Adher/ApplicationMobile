import PrivateViewer from './PrivateViewer';

export const metadata={title:'Lecteur 3D privé',robots:{index:false,follow:false},referrer:'no-referrer'};

export default function IndependentReader() {
  return <PrivateViewer origin={process.env.NEXT_PUBLIC_BT_VIEW_ORIGIN||''}/>;
}
